/**
 * 一覧用の小さな写真(サムネイル・2026-12-03 発注者 案A)の決まり・サーバーでの保存・作り直しの順番。
 * ⚠vitest は env=node(canvas・createImageBitmap 無し)。ブラウザで縮める本体は「作れなければ null」だけを確かめる。
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PHOTO_THUMBNAIL_FIELD,
  PHOTO_THUMBNAIL_MAX_BYTES,
  PHOTO_THUMBNAIL_MAX_EDGE,
  listPhotoSrc,
  looksLikeJpeg,
  thumbnailKeyFor,
  usableThumbnailUrl,
  isUnderOwnPhotoPrefix,
} from "../photo-thumbnail-rules";
import { ownThumbnailKey, photoStorageKeys, readUploadedThumbnail, storeUploadedThumbnail } from "../photo-thumbnail-server";
import { appendPhotoThumbnail, makePhotoThumbnail } from "../photo-thumbnail";
import { runThumbnailBackfill, type BackfillItem, type ThumbnailBackfillKind } from "../photo-thumbnail-backfill";

const seg = (marker: number, payload: Buffer) => {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), len, payload]);
};
/** SOI + 付随情報(APP1) + DQT 風 + SOS + EOI の最小の JPEG。 */
function tinyJpeg(withApp1 = true): Buffer {
  const parts = [Buffer.from([0xff, 0xd8])];
  if (withApp1) parts.push(seg(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS</x:xmpmeta>", "latin1")));
  parts.push(seg(0xdb, Buffer.from([0x00, 0x01])), seg(0xda, Buffer.from([0x01, 0x00])), Buffer.from([0x12, 0x34, 0xff, 0xd9]));
  return Buffer.concat(parts);
}
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("サムネイルの決まり(photo-thumbnail-rules)", () => {
  it("長い辺 480px・512KB まで・欄の名前は thumbnail", () => {
    expect(PHOTO_THUMBNAIL_MAX_EDGE).toBe(480);
    expect(PHOTO_THUMBNAIL_MAX_BYTES).toBe(512 * 1024);
    expect(PHOTO_THUMBNAIL_FIELD).toBe("thumbnail");
  });

  it("保存名は元の写真の隣に「-thumb.jpg」", () => {
    expect(thumbnailKeyFor("properties/p1/photos/1750-uuid.jpeg")).toBe("properties/p1/photos/1750-uuid-thumb.jpg");
    expect(thumbnailKeyFor("buildings/b1/photos/a.png")).toBe("buildings/b1/photos/a-thumb.jpg");
    expect(thumbnailKeyFor("field-survey/pins/x/photos/u")).toBe("field-survey/pins/x/photos/u-thumb.jpg");
    expect(thumbnailKeyFor("a.b/c")).toBe("a.b/c-thumb.jpg"); // フォルダ名の「.」は拡張子ではない
  });

  it("★表示に使うのは /uploads の「…-thumb.jpg」だけ。外の URL・古いモック・関係のない URL は元の写真に戻す", () => {
    expect(usableThumbnailUrl("/uploads/properties/p1/photos/1-thumb.jpg")).toBe("/uploads/properties/p1/photos/1-thumb.jpg");
    for (const bad of [null, undefined, "", "https://evil.example/x-thumb.jpg", "/mock/t.jpg", "/uploads/properties/p2/photos/9.jpg", "/uploads/../x-thumb.jpg"]) {
      expect(usableThumbnailUrl(bad)).toBeNull();
    }
    expect(listPhotoSrc({ fileUrl: "/uploads/a/1.jpg", thumbnailUrl: "/uploads/a/1-thumb.jpg" })).toBe("/uploads/a/1-thumb.jpg");
    expect(listPhotoSrc({ fileUrl: "/uploads/a/1.jpg", thumbnailUrl: null })).toBe("/uploads/a/1.jpg");
    expect(listPhotoSrc({ fileUrl: "/uploads/a/1.jpg", thumbnailUrl: "/property-management/x/t.jpg" })).toBe("/uploads/a/1.jpg");
  });

  it("★元の写真は、その行自身の置き場にあるものだけを持ち主と認める", () => {
    expect(isUnderOwnPhotoPrefix("property", "p1", "properties/p1/photos/1.jpg")).toBe(true);
    expect(isUnderOwnPhotoPrefix("property", "p1", "properties/p10/photos/1.jpg")).toBe(false);
    expect(isUnderOwnPhotoPrefix("property", "p1", "properties/p9/attachments/a.jpg")).toBe(false);
    expect(isUnderOwnPhotoPrefix("building", "b1", "buildings/b1/photos/a.png")).toBe(true);
    expect(isUnderOwnPhotoPrefix("pin", "x", "field-survey/pins/x/photos/u.jpg")).toBe(true);
    expect(isUnderOwnPhotoPrefix("pin", "x", "field-survey/pins/x/photos/../../y/photos/u.jpg")).toBe(false);
    expect(isUnderOwnPhotoPrefix("property", "", "properties//photos/1.jpg")).toBe(false);
    // 符号化・入れ子・区切りの紛れ込みは認めない(確かめた場所と読まれる場所が食い違わないように)
    for (const bad of ["properties/p1/photos/%2e%2e/%2e%2e/p9/attachments/a.jpg", "properties/p1/photos/sub/a.jpg", "properties/p1/photos/a%2fb.jpg", "properties/p1/photos/..", "properties/p1/photos/.a.jpg", "properties/p1/photos/a\\b.jpg"]) {
      expect(isUnderOwnPhotoPrefix("property", "p1", bad), bad).toBe(false);
    }
    expect(isUnderOwnPhotoPrefix("property", "p1", "properties/p1/photos/1750000000000-0f8e2c1a-1111-2222-3333-444455556666.jpeg")).toBe(true);
  });

  it("JPEG の先頭のしるしを見る", () => {
    expect(looksLikeJpeg(tinyJpeg())).toBe(true);
    expect(looksLikeJpeg(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
    expect(looksLikeJpeg(Buffer.from([0xff]))).toBe(false);
  });
});

describe("受け取ったサムネイルを保存する(photo-thumbnail-server)", () => {
  it("★JPEG は付随情報(位置情報など)を落としてから使う", async () => {
    const buf = await readUploadedThumbnail(new Blob([new Uint8Array(tinyJpeg())], { type: "image/jpeg" }));
    expect(buf).not.toBeNull();
    expect(buf!.toString("latin1")).not.toContain("GPS");
    expect(looksLikeJpeg(buf!)).toBe(true);
  });

  it("★JPEG でない・大きすぎる・空・文字列は使わない(写真の保存は止めない=null)", async () => {
    expect(await readUploadedThumbnail(null)).toBeNull();
    expect(await readUploadedThumbnail("x")).toBeNull();
    expect(await readUploadedThumbnail(new Blob([], { type: "image/jpeg" }))).toBeNull();
    expect(await readUploadedThumbnail(new Blob([new Uint8Array(tinyJpeg())], { type: "image/png" }))).toBeNull();
    expect(await readUploadedThumbnail(new Blob([new Uint8Array(Buffer.from("<svg/>"))], { type: "image/jpeg" }))).toBeNull();
    const big = Buffer.concat([tinyJpeg(false), Buffer.alloc(PHOTO_THUMBNAIL_MAX_BYTES)]);
    expect(await readUploadedThumbnail(new Blob([new Uint8Array(big)], { type: "image/jpeg" }))).toBeNull();
  });

  it("★保存名はサーバーが決め、/uploads/<key> を返す。無ければ・保存に失敗したら null", async () => {
    const upload = vi.fn(async (_b: Buffer, o: { key: string }) => ({ url: `/uploads/${o.key}`, key: o.key }));
    const fd = new FormData();
    fd.append(PHOTO_THUMBNAIL_FIELD, new Blob([new Uint8Array(tinyJpeg())], { type: "image/jpeg" }), "evil/../name.jpg");
    expect(await storeUploadedThumbnail(fd, "properties/p1/photos/1-u.jpg", { upload }, "t")).toBe("/uploads/properties/p1/photos/1-u-thumb.jpg");
    expect(upload.mock.calls[0][1]).toMatchObject({ key: "properties/p1/photos/1-u-thumb.jpg", mimeType: "image/jpeg" });

    expect(await storeUploadedThumbnail(new FormData(), "properties/p1/photos/1-u.jpg", { upload }, "t")).toBeNull();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = { upload: vi.fn(async () => { throw new Error("disk full"); }) };
    expect(await storeUploadedThumbnail(fd, "properties/p1/photos/1-u.jpg", failing, "t")).toBeNull();
    expect(JSON.stringify(spy.mock.calls)).not.toContain("properties/p1"); // key を記録に出さない
    spy.mockRestore();
  });

  it("★消すのは元の写真と「この写真のための」サムネイルだけ(他の写真を指す thumbnail_url は消さない)", () => {
    expect(photoStorageKeys({ fileUrl: "/uploads/properties/p1/photos/1.jpg", thumbnailUrl: "/uploads/properties/p1/photos/1-thumb.jpg" })).toEqual([
      "properties/p1/photos/1.jpg",
      "properties/p1/photos/1-thumb.jpg",
    ]);
    expect(photoStorageKeys({ fileUrl: "/uploads/properties/p1/photos/1.jpg", thumbnailUrl: "/uploads/properties/p2/photos/9.jpg" })).toEqual([
      "properties/p1/photos/1.jpg",
    ]);
    expect(photoStorageKeys({ fileUrl: "/uploads/properties/p1/photos/1.jpg", thumbnailUrl: null })).toEqual(["properties/p1/photos/1.jpg"]);
    expect(photoStorageKeys({ fileUrl: "https://x/y.jpg", thumbnailUrl: "/uploads/y-thumb.jpg" })).toEqual([]);
    expect(ownThumbnailKey({ fileUrl: "/uploads/b/1.png", thumbnailUrl: "/uploads/b/1-thumb.jpg" })).toBe("b/1-thumb.jpg");
  });
});

describe("ブラウザで縮める(photo-thumbnail)", () => {
  it("作れない環境(canvas が無い等)では null を返し、送る FormData にも足さない=元の写真だけで保存", async () => {
    const file = new Blob([new Uint8Array(tinyJpeg())], { type: "image/jpeg" });
    expect(await makePhotoThumbnail(file)).toBeNull();
    const fd = new FormData();
    await appendPhotoThumbnail(fd, file);
    expect(fd.has(PHOTO_THUMBNAIL_FIELD)).toBe(false);
  });

  it("写真を上げる4か所すべてで、サムネイルを作って一緒に送る", () => {
    const api = read("src/lib/api-client.ts");
    expect(api).toContain('if (type === "photo") await appendPhotoThumbnail(formData, sendFile);'); // 物件の写真タブ(HEIC は JPEG にした後)
    expect(api).toMatch(/formData\.append\("file", prepared\.file\);\n\s*\/\/[^\n]*\n\s*await appendPhotoThumbnail\(formData, prepared\.file\);\n\s*if \(caption/); // 棟(HEIC は JPEG にした後)
    expect(read("src/components/sales-sheet/editor/PhotoGalleryPanel.tsx")).toContain("await appendPhotoThumbnail(formData, prepared.file);");
    expect(read("src/components/field-survey/use-field-survey-pin-photo-mutations.ts")).toContain("await appendPhotoThumbnail(formData, prepared.file);");
  });

  it("一覧はサムネイル、拡大表示は元の写真", () => {
    const photoTab = read("src/components/properties/photo-tab.tsx");
    expect(photoTab).toContain("src={usableThumbnailUrl(photo.thumbnailUrl) ?? url}");
    expect(photoTab).toMatch(/<SequentialImage\s+priority\s+src=\{url\}/);
    const bTab = read("src/components/buildings/building-photo-tab.tsx");
    expect(bTab).toContain("src={usableThumbnailUrl(photo.thumbnailUrl) ?? normalizeFileUrl(photo.fileUrl)}");
    expect(bTab).toMatch(/<SequentialImage\s+priority\s+src=\{normalizeFileUrl\(lightboxPhoto\.fileUrl\)\}/);
    expect(read("src/components/sales-sheet/editor/PhotoGalleryPanel.tsx")).toContain("src={listPhotoSrc(p)}");
  });
});

describe("すでにある写真の作り直し(runThumbnailBackfill)", () => {
  function deps(batches: Record<ThumbnailBackfillKind, BackfillItem[]>, opts: { failIds?: string[]; skipIds?: string[]; stopAfter?: number } = {}) {
    const order: string[] = [];
    let processed = 0;
    return {
      order,
      d: {
        listBatch: vi.fn(async (kind: ThumbnailBackfillKind, after: string | null) => {
          const all = batches[kind];
          const start = after ? all.findIndex((i) => i.id === after) + 1 : 0;
          return all.slice(start, start + 2);
        }),
        loadOriginal: vi.fn(async (url: string) => (url.includes("missing") ? null : new Blob(["x"]))),
        makeThumbnail: vi.fn(async () => new Blob(["t"])),
        save: vi.fn(async (_k: ThumbnailBackfillKind, id: string) => {
          order.push(id);
          processed++;
          if (opts.failIds?.includes(id)) throw new Error("save failed");
          return opts.skipIds?.includes(id) ? ("skipped" as const) : ("saved" as const);
        }),
        onProgress: vi.fn(),
        shouldStop: () => opts.stopAfter !== undefined && processed >= opts.stopAfter,
      },
    };
  }
  const items = (ids: string[]) => ids.map((id) => ({ id, fileUrl: `/uploads/${id}.jpg` }));

  it("★種類ごとに id の順に1枚ずつ。失敗・元の写真が無い写真は飛ばして数え、最後まで進む", async () => {
    const { d, order } = deps(
      { property: [...items(["a1", "a2", "a3"]), { id: "a4", fileUrl: null }], building: items(["b1"]), pin: [] },
      { failIds: ["a2"], skipIds: ["a3"] },
    );
    const r = await runThumbnailBackfill(d);
    expect(order).toEqual(["a1", "a2", "a3", "b1"]);
    expect(r).toEqual([
      { kind: "property", saved: 1, skipped: 1, failed: 2 },
      { kind: "building", saved: 1, skipped: 0, failed: 0 },
      { kind: "pin", saved: 0, skipped: 0, failed: 0 },
    ]);
    // 続きは最後に見た id から取る(同じ写真を2度取らない)
    expect(d.listBatch.mock.calls.map((c) => c[1])).toEqual([null, "a2", "a4", null, "b1", null]);
  });

  it("★止めたらそこで終わる(次に開けば、まだ無い写真から続き)", async () => {
    const { d, order } = deps({ property: items(["a1", "a2", "a3"]), building: items(["b1"]), pin: [] }, { stopAfter: 2 });
    await runThumbnailBackfill(d);
    expect(order).toEqual(["a1", "a2"]);
  });

  it("一覧が取れない種類はそこまでにして、次の種類へ進む", async () => {
    const { d, order } = deps({ property: items(["a1"]), building: items(["b1"]), pin: [] });
    d.listBatch.mockImplementationOnce(async () => { throw new Error("500"); });
    const r = await runThumbnailBackfill(d);
    expect(order).toEqual(["b1"]);
    expect(r[0].failed).toBe(1);
  });
});
