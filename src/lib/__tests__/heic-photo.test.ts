/**
 * HEIC / HEIF の写真を使えるようにする(2026-12-03 発注者「HEIC形式は使えるようにして」)。
 * - 見分け方(型・名前・先頭のバイト)
 * - ブラウザが読めないとき heic-to で JPEG にしてから縮める(物件・棟・販売図面・ピン・LP)
 * - サーバーは HEIC をそのまま保存しない
 * heic-to 本体(WebAssembly)は node では動かさず、モックで呼ばれ方を確かめる。
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const { heicTo } = vi.hoisted(() => ({ heicTo: vi.fn() }));
vi.mock("heic-to/next", () => ({ heicTo }));

import {
  HEIF_ACCEPT_EXTENSIONS,
  HEIF_UPLOAD_REJECTED_MESSAGE,
  heifConvertedFileName,
  isHeifUpload,
  isPhotoCandidate,
  looksLikeHeifByTypeOrName,
  looksLikeHeifBytes,
} from "@/lib/heic-photo-rules";
import { convertHeifToJpegFile, isHeifPhoto } from "@/lib/heic-photo";
import { prepareFieldSurveyPhotoForUpload, prepareHeifPhotoForUpload } from "@/lib/field-survey-photo-prepare";
import { prepareLpAssetForUpload } from "@/lib/lp-asset-prepare";
import { uploadPhotoFiles } from "@/components/sales-sheet/editor/PhotoGalleryPanel";

const ftyp = (brand: string) => {
  const b = new Uint8Array(32);
  b.set([0, 0, 0, 0x18], 0);
  b.set(Array.from("ftyp", (c) => c.charCodeAt(0)), 4);
  b.set(Array.from(brand, (c) => c.charCodeAt(0)), 8);
  return b;
};
const JPEG_HEAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);

/** canvas と createImageBitmap のモック。HEIC(型 or 名前)は読めない=Windows の Chrome と同じ。 */
function stubBrowser(opts: { safariCanDecodeHeic?: boolean } = {}) {
  const draws: { width: number; height: number }[] = [];
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async (src: Blob & { name?: string }) => {
      const heif = src.type === "image/heic" || src.type === "image/heif" || /\.heic$/i.test(src.name ?? "") || src.type === "";
      if (heif && !opts.safariCanDecodeHeic) throw new Error("cannot decode");
      return { width: 4032, height: 3024, close: vi.fn() };
    }),
  );
  vi.stubGlobal("document", {
    createElement: (tag: string) => {
      if (tag !== "canvas") throw new Error(tag);
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({ fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() }),
        toBlob: (cb: (b: Blob | null) => void, type?: string) => {
          draws.push({ width: canvas.width, height: canvas.height });
          cb(new Blob([new Uint8Array(2000)], { type }));
        },
      };
      return canvas;
    },
  });
  return { draws };
}

afterEach(() => {
  vi.unstubAllGlobals();
  heicTo.mockReset();
});

describe("HEIC / HEIF の見分け方(heic-photo-rules)", () => {
  it("型か名前で分かる(Windows は型が空のことがある)", () => {
    expect(looksLikeHeifByTypeOrName({ type: "image/heic", name: "a" })).toBe(true);
    expect(looksLikeHeifByTypeOrName({ type: "image/heif", name: "a" })).toBe(true);
    expect(looksLikeHeifByTypeOrName({ type: "", name: "IMG_0001.HEIC" })).toBe(true);
    expect(looksLikeHeifByTypeOrName({ type: "", name: "x.heif" })).toBe(true);
    expect(looksLikeHeifByTypeOrName({ type: "image/jpeg", name: "a.jpg" })).toBe(false);
    expect(looksLikeHeifByTypeOrName({ type: "", name: "heic.jpg" })).toBe(false);
  });

  it("先頭のバイト(ftyp の brand)で分かる。AVIF・JPEG は HEIC ではない", () => {
    for (const brand of ["heic", "heix", "mif1", "msf1", "hevc"]) expect(looksLikeHeifBytes(ftyp(brand))).toBe(true);
    expect(looksLikeHeifBytes(ftyp("avif"))).toBe(false);
    expect(looksLikeHeifBytes(ftyp("isom"))).toBe(false);
    expect(looksLikeHeifBytes(JPEG_HEAD)).toBe(false);
    expect(looksLikeHeifBytes(new Uint8Array(4))).toBe(false);
  });

  it("写真として受け取るもの・選択欄の拡張子・変換後の名前", () => {
    expect(isPhotoCandidate({ type: "image/png", name: "a.png" })).toBe(true);
    expect(isPhotoCandidate({ type: "", name: "IMG.HEIC" })).toBe(true);
    expect(isPhotoCandidate({ type: "application/pdf", name: "a.pdf" })).toBe(false);
    expect(HEIF_ACCEPT_EXTENSIONS).toBe(".heic,.heif");
    expect(heifConvertedFileName("IMG_0001.HEIC")).toBe("IMG_0001.jpg");
    expect(heifConvertedFileName("")).toBe("photo.jpg");
  });

  it("サーバー: 型・名前・中身のどれかが HEIC なら HEIC(型を偽っても中身で分かる)", () => {
    expect(isHeifUpload({ type: "image/heic", name: "a", head: JPEG_HEAD })).toBe(true);
    expect(isHeifUpload({ type: "image/jpeg", name: "a.jpg", head: ftyp("heic") })).toBe(true);
    expect(isHeifUpload({ type: "image/jpeg", name: "a.jpg", head: JPEG_HEAD })).toBe(false);
  });

  it("isHeifPhoto: 型が空なら中身を見る・普通の写真の型なら中身を読まない", async () => {
    expect(await isHeifPhoto(new File([ftyp("heic")], "noext", { type: "" }))).toBe(true);
    expect(await isHeifPhoto(new File([JPEG_HEAD], "noext", { type: "" }))).toBe(false);
    expect(await isHeifPhoto(new File([ftyp("heic")], "a.jpg", { type: "image/jpeg" }))).toBe(false);
  });
});

describe("heic-to で JPEG にする(heic-photo)", () => {
  it("JPEG を 0.9 で作り、名前を .jpg にする", async () => {
    heicTo.mockResolvedValue(new Blob([new Uint8Array(500)], { type: "image/jpeg" }));
    const out = await convertHeifToJpegFile(new File([ftyp("heic")], "IMG_1.HEIC", { type: "image/heic" }));
    expect(heicTo).toHaveBeenCalledWith(expect.objectContaining({ type: "image/jpeg", quality: 0.9 }));
    expect(out?.type).toBe("image/jpeg");
    expect(out?.name).toBe("IMG_1.jpg");
  });

  it("読めなければ null(例外を外に出さない)", async () => {
    heicTo.mockRejectedValue(new Error("libheif"));
    expect(await convertHeifToJpegFile(new File([ftyp("heic")], "a.heic"))).toBeNull();
  });
});

describe("送る前の準備(field-survey-photo-prepare)", () => {
  it("★ブラウザが HEIC を読めない(Windows の Chrome)とき、heic-to で JPEG にしてから縮める", async () => {
    const { draws } = stubBrowser();
    heicTo.mockResolvedValue(new Blob([new Uint8Array(3000)], { type: "image/jpeg" }));
    const r = await prepareFieldSurveyPhotoForUpload(new File([ftyp("heic")], "IMG_0001.HEIC", { type: "image/heic" }));
    expect(heicTo).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.file.type).toBe("image/jpeg");
      expect(r.file.name).toBe("IMG_0001.jpg");
    }
    expect(draws[0]).toEqual({ width: 2560, height: 1920 });
  });

  it("★型が空の HEIC(Windows でよくある)も中身で見分けて変換する", async () => {
    stubBrowser();
    heicTo.mockResolvedValue(new Blob([new Uint8Array(3000)], { type: "image/jpeg" }));
    const r = await prepareFieldSurveyPhotoForUpload(new File([ftyp("mif1")], "photo", { type: "" }));
    expect(heicTo).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
  });

  it("Safari のように HEIC を読めるブラウザでは heic-to を読み込まない", async () => {
    stubBrowser({ safariCanDecodeHeic: true });
    const r = await prepareFieldSurveyPhotoForUpload(new File([ftyp("heic")], "a.heic", { type: "image/heic" }));
    expect(r.ok).toBe(true);
    expect(heicTo).not.toHaveBeenCalled();
  });

  it("heic-to でも読めないときだけ、カメラの設定の案内を出す", async () => {
    stubBrowser();
    heicTo.mockRejectedValue(new Error("broken"));
    const r = await prepareFieldSurveyPhotoForUpload(new File([ftyp("heic")], "a.heic", { type: "image/heic" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/互換性優先/);
  });

  it("壊れた JPEG など HEIC でない写真では heic-to を読まない", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new Error("x"); }));
    const big = new File([JPEG_HEAD], "a.png", { type: "image/bmp" });
    const r = await prepareFieldSurveyPhotoForUpload(big);
    expect(r.ok).toBe(false);
    expect(heicTo).not.toHaveBeenCalled();
  });

  it("物件・棟・販売図面: HEIC だけ変え、ほかの写真はそのまま(画質を落とさない)", async () => {
    const jpeg = new File([JPEG_HEAD], "a.jpg", { type: "image/jpeg" });
    const kept = await prepareHeifPhotoForUpload(jpeg);
    expect(kept).toEqual({ ok: true, file: jpeg, converted: false });

    stubBrowser();
    heicTo.mockResolvedValue(new Blob([new Uint8Array(3000)], { type: "image/jpeg" }));
    const conv = await prepareHeifPhotoForUpload(new File([ftyp("heic")], "b.HEIC", { type: "image/heic" }));
    expect(conv.ok && conv.converted && conv.file.type).toBe("image/jpeg");
  });
});

describe("LP の写真(lp-asset-prepare)", () => {
  it("★ブラウザが読めない HEIC(型が空)も heic-to で JPEG にして登録できる", async () => {
    stubBrowser();
    heicTo.mockResolvedValue(new Blob([new Uint8Array(3000)], { type: "image/jpeg" }));
    const r = await prepareLpAssetForUpload(new File([ftyp("heic")], "IMG_9.HEIC", { type: "" }));
    expect(heicTo).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.fileName).toBe("IMG_9.jpg");
  });

  it("HEIC でない読めない画像は heic-to を使わず案内を出す", async () => {
    stubBrowser();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new Error("x"); }));
    const r = await prepareLpAssetForUpload(new File([JPEG_HEAD], "a.png", { type: "image/png" }));
    expect(r.ok).toBe(false);
    expect(heicTo).not.toHaveBeenCalled();
  });
});

describe("販売図面作成の写真ギャラリー(uploadPhotoFiles)", () => {
  it("★HEIC は JPEG にしてから送る(型が空でも除外しない)", async () => {
    stubBrowser();
    heicTo.mockResolvedValue(new Blob([new Uint8Array(3000)], { type: "image/jpeg" }));
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 201 }));
    const r = await uploadPhotoFiles("p-1", [new File([ftyp("heic")], "IMG_2.HEIC", { type: "" })], fetchImpl as unknown as typeof fetch);
    expect(r).toMatchObject({ succeededCount: 1, rejectedCount: 0, failedCount: 0 });
    const body = (fetchImpl.mock.calls[0] as unknown as [string, { body: FormData }])[1].body;
    const sent = body.get("file") as File;
    expect(sent.type).toBe("image/jpeg");
    expect(sent.name).toBe("IMG_2.jpg");
  });

  it("変換できない HEIC は送らずに失敗に数え、理由を返す", async () => {
    stubBrowser();
    heicTo.mockRejectedValue(new Error("broken"));
    const fetchImpl = vi.fn();
    const r = await uploadPhotoFiles("p-1", [new File([ftyp("heic")], "x.heic", { type: "image/heic" })], fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(r.failedCount).toBe(1);
    expect(r.firstErrorMessage).toMatch(/互換性優先/);
  });
});

describe("つなぎ込み(ソースの確認)", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

  it("物件・棟の写真を送る関数が、送る前に HEIC を変える", () => {
    const client = read("src/lib/api-client.ts");
    expect(client).toMatch(/const prepared = await prepareHeifPhotoForUpload\(file\);[\s\S]*?sendFile = prepared\.file;[\s\S]*?formData\.append\("file", sendFile\)/);
    expect(client).toMatch(/export async function uploadBuildingPhoto[\s\S]*?prepareHeifPhotoForUpload\(file\)[\s\S]*?formData\.append\("file", prepared\.file\)/);
  });

  it("サーバー(物件・棟)は HEIC をそのまま保存せず断る", () => {
    for (const p of ["src/app/api/properties/[id]/photos/route.ts", "src/app/api/buildings/[id]/photos/route.ts"]) {
      const src = read(p);
      expect(src).toMatch(/isHeifUpload\(\{ type: mimeType, name: fileName, head: buffer\.subarray\(0, 16\) \}\)[\s\S]{0,80}HEIF_UPLOAD_REJECTED_MESSAGE/);
      expect(src.indexOf("isHeifUpload(")).toBeLessThan(src.indexOf("storage.upload("));
    }
    expect(HEIF_UPLOAD_REJECTED_MESSAGE).toMatch(/開き直して/);
  });

  it("写真を選ぶ欄(カメラ直起動を除く)に .heic,.heif を足している", () => {
    expect(read("src/components/properties/photo-tab.tsx")).toContain("${HEIF_ACCEPT_EXTENSIONS}");
    expect(read("src/components/buildings/building-photo-tab.tsx").match(/\$\{HEIF_ACCEPT_EXTENSIONS\}/g)).toHaveLength(2);
    expect(read("src/components/sales-sheet/editor/PhotoGalleryPanel.tsx")).toContain("${HEIF_ACCEPT_EXTENSIONS}");
    expect(read("src/components/sale-dm/lp-asset-library.tsx")).toContain("${HEIF_ACCEPT_EXTENSIONS}");
    for (const p of ["src/components/field-survey/pin-create-modal.tsx", "src/components/field-survey/pin-detail-panel.tsx"]) {
      const src = read(p);
      expect(src).toMatch(/accept="image\/\*"\s+capture="environment"/);
      expect(src.match(/\$\{HEIF_ACCEPT_EXTENSIONS\}/g)).toHaveLength(1);
    }
  });

  it("heic-to は import() で、HEIC を選んだときだけ読み込む(ほかに静的 import しない)", () => {
    expect(read("src/lib/heic-photo.ts")).toContain('await import("heic-to/next")');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(join(process.cwd(), dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) {
          if (e.name !== "__tests__") walk(rel);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(e.name)) continue;
        if (/(from|import\()\s*["']heic-to/.test(read(rel))) hits.push(rel);
      }
    };
    walk("src");
    expect(hits).toEqual(["src/lib/heic-photo.ts"]);
  });
});
