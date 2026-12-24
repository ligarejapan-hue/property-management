/**
 * 大きいPDFを受け取る口は proxy を通さない(2026-10-10・@codex PR#498 P1)。
 *
 * proxy があると Next.js は本文を proxyClientMaxBodySize(既定 10MB)まで先読みし、超えた分を
 * 黙って切る。上限を全体に上げると、クッキーの有無しか見ない proxy の手前で認証前の送信に
 * メモリを使わせることになるので、対象の口だけを matcher から外した。
 * ⚠外した口は「認証 → 大きさの事前チェック → 本文を読む」の順であることも、ここで走査して固定する。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import nextConfig from "../../../next.config";
import { config, LARGE_UPLOAD_API_PATTERN, SUBMIT_UPLOAD_PATTERN } from "@/proxy";

const matcher = config.matcher[0];
// Next の matcher はパス全体に対する正規表現として評価される。
const re = new RegExp(`^${matcher}$`);

describe("proxy の matcher", () => {
  it.each([
    "/api/properties/0b6f6c1e-0000-4000-8000-000000000000/attachments",
    "/api/properties/0b6f6c1e-0000-4000-8000-000000000000/attachments/scan",
    "/api/properties/0b6f6c1e-0000-4000-8000-000000000000/attachments/split",
    "/api/properties/0b6f6c1e-0000-4000-8000-000000000000/attachments/split-analyze",
    "/api/import/paste",
    "/api/import/paste/commit",
    "/api/import/detect",
    "/api/report-inbox",
    "/api/properties/0b6f6c1e-0000-4000-8000-000000000000/rooms/0b6f6c1e-0000-4000-8000-000000000001/floorplan",
    // iPhone のショートカットから 3D を受け取る口(300MB まで・2026-12-25)
    "/api/shortcut/models",
  ])("大きいPDFを受け取る口は proxy を通さない: %s", (p) => {
    expect(re.test(p)).toBe(false);
  });

  it.each([
    "/",
    "/properties",
    "/api/properties",
    "/api/properties/abc",
    "/api/properties/abc/photos",
    "/api/properties/abc/attachments/att-1",
    "/api/properties/abc/attachments/scan/x",
    "/api/properties/abc/attachments/split/x",
    "/api/properties/abc/attachments/split-other",
    "/api/import/paste/excel",
    "/api/import/paste-other",
    "/api/import/jobs",
    "/api/import/detect/x",
    "/api/import/detect-other",
    "/api/report-inbox/search",
    "/api/report-inbox/abc/attach",
    "/api/report-inbox/abc/file",
    "/api/properties/abc/rooms",
    "/api/properties/abc/rooms/r1",
    "/api/properties/abc/rooms/r1/floorplan/pages",
    "/api/properties/abc/rooms/files/f1",
    "/api/shortcut/rooms",
    "/api/shortcut/properties",
    "/api/shortcut/floorplans",
    "/api/shortcut/models/x",
    "/api/shortcut/models-other",
    "/x/api/shortcut/models",
  ])("それ以外の画面・API は今までどおり proxy を通る: %s", (p) => {
    expect(re.test(p)).toBe(true);
  });

  it("matcher の文字列と、テスト用に公開した対象の一覧が一致している", () => {
    expect(matcher).toContain(LARGE_UPLOAD_API_PATTERN);
  });

  it("★本文の先読みの上限は全体では上げない(proxyClientMaxBodySize は既定のまま)", () => {
    const exp = nextConfig.experimental as { proxyClientMaxBodySize?: unknown } | undefined;
    expect(exp?.proxyClientMaxBodySize).toBeUndefined();
  });
});

describe("nginx の見本(アプリ全体を nginx で出す構成)も、8つの口だけ大きい送信と長い待ちを許す", () => {
  const conf = readFileSync(path.join(process.cwd(), "deploy/nginx/property-management.conf.example"), "utf8");
  const m = /location ~ (\^\/api\/[^\s]+) \{([\s\S]*?)\n    \}/.exec(conf);

  it("専用の location があり、上限 52MB・待ち 300 秒", () => {
    expect(m).not.toBeNull();
    expect(m![2]).toMatch(/client_max_body_size 52m;/);
    expect(m![2]).toMatch(/proxy_read_timeout\s+300s;/);
    expect(m![2]).toMatch(/proxy_send_timeout\s+300s;/);
  });

  it("対象は proxy の除外と同じ9つの口だけ", () => {
    const re = new RegExp(m![1]);
    for (const p of [
      "/api/properties/0b6f6c1e-0000-4000-8000-000000000000/rooms/0b6f6c1e-0000-4000-8000-000000000001/floorplan",
      "/api/properties/0b6f6c1e-0000-4000-8000-000000000000/attachments",
      "/api/properties/0b6f6c1e-0000-4000-8000-000000000000/attachments/scan",
      "/api/properties/0b6f6c1e-0000-4000-8000-000000000000/attachments/split",
      "/api/properties/0b6f6c1e-0000-4000-8000-000000000000/attachments/split-analyze",
      "/api/import/paste",
      "/api/import/paste/commit",
      "/api/import/detect",
      "/api/report-inbox",
    ]) {
      expect(re.test(p), p).toBe(true);
    }
    for (const p of ["/api/properties/abc/photos", "/api/import/paste/excel", "/api/properties/abc/attachments/att-1", "/api/report-inbox/abc/attach", "/api/properties/abc/rooms/r1/floorplan/pages", "/api/properties/abc/rooms/r1"]) {
      expect(re.test(p), p).toBe(false);
    }
  });

  it("待ち時間は、順番待ち(前の1本+自分)の最大より長い", async () => {
    const { TIMEOUT_MS } = await import("@/lib/pdf-compress/run");
    expect(300 * 1000).toBeGreaterThan(TIMEOUT_MS * 2);
  });

  it("まとめてある PDF の見出しの読み取りも、前の1本の圧縮を待って収まる", async () => {
    const { TIMEOUT_MS } = await import("@/lib/pdf-compress/run");
    const { OCR_TIMEOUT_MS } = await import("@/lib/pdf-split/run");
    expect(300 * 1000).toBeGreaterThan(TIMEOUT_MS + OCR_TIMEOUT_MS);
  });
});

describe("iPhone のショートカットから 3D を受け取る口は、本文を読む前にトークン・大きさ・権限・部屋を確かめる", () => {
  const route = readFileSync(path.join(process.cwd(), "src/app/api/shortcut/models/route.ts"), "utf8");
  const lib = readFileSync(path.join(process.cwd(), "src/lib/rooms/shortcut-model.ts"), "utf8");

  it("トークン → Content-Length → 権限・物件 → 部屋 → 本文 の順", () => {
    const body = route.slice(route.indexOf("export async function POST"));
    const order = [
      "resolveApiTokenSession(request.headers)",
      "declaredModelSize(request.headers)",
      "requireRoomPropertyFor(",
      "parseShortcutRoomTarget(",
      "receiveShortcutModel(request.body",
    ].map((s) => body.indexOf(s));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // 本文に触るのは receiveShortcutModel だけ(その1回だけ)。
    expect(body.split("request.body").length - 1).toBe(1);
  });

  it("本文を一度に全部読む呼び方は使わない(8MB ずつ流す)", () => {
    for (const src of [route, lib]) {
      for (const bad of [".arrayBuffer(", ".formData(", ".json(", ".text(", ".blob(", ".bytes("]) {
        expect(src.includes(bad), bad).toBe(false);
      }
    }
    expect(lib).toContain("body.getReader()");
    expect(lib).toContain("expectedChunkLength(fileSize, index)");
  });

  it("この口はログインの cookie では守られない=route がトークンを確かめる(公開の道には足さない)", async () => {
    const { isPublicPath } = await import("@/proxy");
    // proxy そのものを通らないので、公開の道の一覧に足す必要は無い(足すと、意味の無い行が残る)。
    expect(isPublicPath("/api/shortcut/models")).toBe(false);
    expect(isPublicPath("/api/shortcut/rooms")).toBe(true);
  });

  it("nginx の見本: 専用の location で 310MB・溜めずに流す・待ち 900 秒", () => {
    const conf = readFileSync(path.join(process.cwd(), "deploy/nginx/property-management.conf.example"), "utf8");
    const m = /location = \/api\/shortcut\/models \{([\s\S]*?)\n    \}/.exec(conf);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/client_max_body_size 310m;/);
    expect(m![1]).toMatch(/proxy_request_buffering\s+off;/);
    expect(m![1]).toMatch(/proxy_read_timeout\s+900s;/);
    expect(m![1]).toMatch(/proxy_send_timeout\s+900s;/);
  });
});

describe("部屋の間取り図の PDF の受け口(PUT)は、本文を読む前に認証と大きさの確認をする", () => {
  it("requireRoomProperty → assertImportMultipartBodySize → request.formData() の順", () => {
    const src = readFileSync(path.join(process.cwd(), "src/app/api/properties/[id]/rooms/[roomId]/floorplan/route.ts"), "utf8");
    const put = src.slice(src.indexOf("export async function PUT"), src.indexOf("export async function DELETE"));
    const auth = put.indexOf("requireRoomProperty(");
    const guard = put.indexOf("assertImportMultipartBodySize(");
    const read = put.indexOf("request.formData()");
    expect(auth).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(auth);
    expect(read).toBeGreaterThan(guard);
    expect(put.indexOf("request.json()")).toBe(-1);
    // requireRoomProperty は最初にログインを確かめる。
    const helper = readFileSync(path.join(process.cwd(), "src/lib/rooms/server.ts"), "utf8");
    const fn = helper.slice(helper.indexOf("export async function requireRoomProperty"));
    expect(fn.indexOf("getApiSession()")).toBeGreaterThan(-1);
    expect(fn.indexOf("getApiSession()")).toBeLessThan(fn.indexOf("prisma."));
  });
});

describe("proxy を通さない口は、本文を読む前に認証と大きさの確認をする", () => {
  const root = process.cwd();
  it.each([
    "src/app/api/properties/[id]/attachments/route.ts",
    "src/app/api/properties/[id]/attachments/scan/route.ts",
    "src/app/api/properties/[id]/attachments/split/route.ts",
    "src/app/api/properties/[id]/attachments/split-analyze/route.ts",
    "src/app/api/import/paste/route.ts",
    "src/app/api/import/paste/commit/route.ts",
    "src/app/api/import/detect/route.ts",
    "src/app/api/report-inbox/route.ts",
  ])("%s", (file) => {
    const src = readFileSync(path.join(root, file), "utf8");
    const post = src.slice(src.indexOf("export async function POST"));
    const auth = post.indexOf("getApiSession()");
    const firstRead = Math.min(
      ...["request.formData()", "request.json()"].map((s) => {
        const i = post.indexOf(s);
        return i === -1 ? Infinity : i;
      }),
    );
    expect(auth).toBeGreaterThan(-1);
    expect(firstRead).toBeLessThan(Infinity);
    expect(auth).toBeLessThan(firstRead);
    // 本文を読む呼び出しの直前に、Content-Length の確認がある。
    for (const s of ["request.formData()", "request.json()"]) {
      let i = post.indexOf(s);
      while (i !== -1) {
        const before = post.slice(0, i);
        const lastGuard = Math.max(
          before.lastIndexOf("assertImportMultipartBodySize("),
          before.lastIndexOf("assertImportJsonBodySize("),
        );
        expect(lastGuard, `${file}: ${s} の前に大きさの確認が無い`).toBeGreaterThan(-1);
        i = post.indexOf(s, i + 1);
      }
    }
  });
});

describe("お客様の書類提出の受け口も proxy を通さない(大きい PDF を縮める・2026-11-06)", () => {
  const TOKEN = `${"A".repeat(22)}.${"b".repeat(43)}`;
  it("受け口(/submit/<トークン>/upload)は proxy を通さない。ページは今までどおり通る", () => {
    expect(re.test(`/submit/${TOKEN}/upload`)).toBe(false);
    expect(re.test(`/submit/${TOKEN}`)).toBe(true);
    expect(re.test(`/submit/${TOKEN}/upload/x`)).toBe(true);
    expect(matcher).toContain(SUBMIT_UPLOAD_PATTERN);
  });

  it("受け口は、署名の確認と大きさの事前確認のあとで本文を読む", () => {
    const src = readFileSync(path.join(process.cwd(), "src/app/submit/[token]/upload/route.ts"), "utf8");
    const post = src.slice(src.indexOf("export async function POST"));
    const read = post.indexOf("req.formData()");
    expect(read).toBeGreaterThan(-1);
    expect(post.indexOf("content-length")).toBeGreaterThan(-1);
    expect(post.indexOf("content-length")).toBeLessThan(read);
    expect(post.indexOf("verifyDocLinkToken(")).toBeGreaterThan(-1);
    expect(post.indexOf("verifyDocLinkToken(")).toBeLessThan(read);
    expect(post.indexOf("reservePublicSlot(")).toBeGreaterThan(post.indexOf("verifyDocLinkToken("));
    expect(post.indexOf("reservePublicSlot(")).toBeLessThan(read);
  });

  it("nginx の見本の /submit/ の location は上限 32MB・待ち 300 秒", () => {
    const conf = readFileSync(path.join(process.cwd(), "deploy/nginx/property-management.conf.example"), "utf8");
    const m = /location ~ "\^\/submit\/[^"]+" \{([\s\S]*?)\n    \}/.exec(conf);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/client_max_body_size 32m;/);
    expect(m![1]).toMatch(/proxy_read_timeout\s+300s;/);
    expect(m![1]).toMatch(/proxy_send_timeout\s+300s;/);
  });
});
