/**
 * 「間取り・3D」の公開リンク(/rooms/・2026-12-19)の守り。
 * proxy.ts は "/rooms/" を前方一致で公開する=src/app/rooms の下に社内の画面・API を置くと、ログインなしで開けてしまう。
 * ここで「決まったファイルだけ」を守る。相手のページの部品にダウンロードの口・ファイル名が無いことも見る。
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import { isPublicPath } from "@/proxy";

const ROOT = path.join(process.cwd(), "src/app/rooms");

function list(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? list(p) : [path.relative(ROOT, p).replace(/\\/g, "/")];
  });
}

describe("/rooms/ の公開の範囲", () => {
  it("src/app/rooms の下は、公開リンクのページとファイルの道だけ", () => {
    expect(list(ROOT).sort()).toEqual([
      "[token]/f/[fileId]/route.ts",
      "[token]/not-found.tsx",
      "[token]/page.tsx",
      "[token]/t/[fileId]/route.ts",
    ]);
  });

  it("proxy は /rooms/ を公開・社内の似た道は公開しない", () => {
    expect(isPublicPath("/rooms/abc")).toBe(true);
    expect(isPublicPath("/rooms")).toBe(false);
    expect(isPublicPath("/roomsx/a")).toBe(false);
    expect(isPublicPath("/api/properties/x/rooms/share")).toBe(false);
  });

  it("相手のページの部品にダウンロードの口・ファイル名・社内の API が無い", () => {
    const src = readFileSync(path.join(process.cwd(), "src/components/rooms-public/room-share-page.tsx"), "utf8");
    expect(src).not.toMatch(/\bdownload\b(?!List)/);
    expect(src).not.toContain("fileName");
    expect(src).not.toContain("/api/");
    expect(src).toContain('controlsList="nodownload"');
  });
});
