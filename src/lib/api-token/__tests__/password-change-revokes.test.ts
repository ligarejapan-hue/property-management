/**
 * パスワードを書き換える道は、すべてその人の API トークンも同じ取引で無効にする(2026-12-25)。
 * ログインの続きはパスワードが変わると切れる(auth.ts の pwv)。トークンだけ使え続けるのを防ぐ。
 * 新しくパスワードを書き換える道を足したら、ここに足すこと(走査で見つける)。
 */
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

import { revokeAllApiTokensOfUser } from "../revoke";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf-8").replace(/\r\n/g, "\n");

/** passwordHash を書き換える API(作るだけの新規登録は除く=まだトークンが無い)。 */
const WRITERS = [
  "src/app/api/me/change-password/route.ts",
  "src/app/api/admin/users/[id]/reset-password/route.ts",
  "src/app/api/admin/users/[id]/route.ts",
];

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === "__tests__" ? [] : walk(p);
    return d.name === "route.ts" ? [p] : [];
  });
}

describe("パスワードの書き換えとトークンの無効化", () => {
  it("passwordHash を書き換える API は、ここに挙げたものだけ(新しい道を見落とさない)", () => {
    const found = walk(path.join(process.cwd(), "src/app/api"))
      .map((p) => path.relative(process.cwd(), p).split(path.sep).join("/"))
      .filter((rel) => /passwordHash(\s*[:=]|,)/.test(read(rel)) && /\.update\(/.test(read(rel)));
    expect(found.sort()).toEqual([...WRITERS].sort());
  });

  for (const rel of WRITERS) {
    it(`${rel} は同じ取引の中でトークンを無効にする`, () => {
      const src = read(rel);
      expect(src).toContain('import { revokeAllApiTokensOfUser } from "@/lib/api-token/revoke";');
      const tx = src.indexOf("$transaction(");
      expect(tx).toBeGreaterThan(-1);
      expect(src.indexOf("revokeAllApiTokensOfUser(tx,", tx)).toBeGreaterThan(tx);
    });
  }

  it("無効にするのは、その人のまだ使えるトークンだけ", async () => {
    const updateMany = vi.fn(async () => ({ count: 2 }));
    const now = new Date("2026-12-25T00:00:00Z");
    const n = await revokeAllApiTokensOfUser({ apiToken: { updateMany } } as never, "u-1", now);
    expect(n).toBe(2);
    expect(updateMany).toHaveBeenCalledWith({ where: { userId: "u-1", revokedAt: null }, data: { revokedAt: now } });
  });
});
