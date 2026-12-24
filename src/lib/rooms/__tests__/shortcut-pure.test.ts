import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { roomsMissingPages } from "../auto-pages";
import { SHORTCUT_SEARCH_MAX, normalizeShortcutSearch, shortcutPropertyUrl, shortcutResultMessage } from "../shortcut";

describe("物件の URL", () => {
  it("https の入口があれば絶対 URL・無ければ道だけ", () => {
    expect(shortcutPropertyUrl("https://app.example.test/", "p1")).toBe("https://app.example.test/properties/p1?tab=rooms");
    expect(shortcutPropertyUrl(null, "p1")).toBe("/properties/p1?tab=rooms");
    expect(shortcutPropertyUrl("http://insecure.example.test", "p1")).toBe("/properties/p1?tab=rooms");
    expect(shortcutPropertyUrl("javascript:alert(1)", "p1")).toBe("/properties/p1?tab=rooms");
  });
});

describe("探す言葉を整える", () => {
  it("前後の空白・改行を落とし、空なら null・長すぎる分は切る", () => {
    expect(normalizeShortcutSearch("  見本 ")).toBe("見本");
    expect(normalizeShortcutSearch("見本\n")).toBe("見本");
    expect(normalizeShortcutSearch("   ")).toBeNull();
    expect(normalizeShortcutSearch(null)).toBeNull();
    expect([...(normalizeShortcutSearch("あ".repeat(100)) ?? "")]).toHaveLength(SHORTCUT_SEARCH_MAX);
  });
});

describe("通知の1行", () => {
  it("面積ありは ㎡ と 帖・無ければ案内", () => {
    expect(shortcutResultMessage("LDK", 2295)).toBe("LDK 22.95㎡(14.1帖)を登録しました");
    expect(shortcutResultMessage("LDK", null)).toContain("面積は読み取れませんでした");
  });
});

describe("タブを開いたときに作るページの画像", () => {
  const room = (id: string, pageCount: number, pages: number[]) => ({
    id,
    name: id,
    floorplan: { id: `fp-${id}`, pageCount, pages: pages.map((pageNo) => ({ pageNo })) },
  });
  it("足りないページがある間取り図だけ・一度試したものは除く", () => {
    const rooms = [room("a", 2, []), room("b", 2, [1, 2]), room("c", 3, [1, 3]), { id: "d", name: "d", floorplan: null }];
    expect(roomsMissingPages(rooms, new Set()).map((r) => r.id)).toEqual(["a", "c"]);
    expect(roomsMissingPages(rooms, new Set(["fp-a"])).map((r) => r.id)).toEqual(["c"]);
  });

  it("部屋のタブは、編集できる人のときだけ自動で作る", () => {
    const src = readFileSync("src/components/properties/rooms-tab.tsx", "utf8").replace(/\r\n/g, "\n");
    expect(src).toContain("if (!canWrite || !data || autoPagesRunning.current) return;");
    expect(src).toContain("roomsMissingPages(data.rooms, autoPagesTried.current)");
  });
});

describe("門番", () => {
  it("ショートカットの2つの道は cookie 無しで route まで届く(route がトークンを確かめる)", () => {
    const src = readFileSync("src/proxy.ts", "utf8");
    expect(src).toContain('"/api/shortcut/properties",');
    expect(src).toContain('"/api/shortcut/floorplans",');
    for (const p of ["src/app/api/shortcut/properties/route.ts", "src/app/api/shortcut/floorplans/route.ts"]) {
      const route = readFileSync(p, "utf8");
      expect(route).toContain("await resolveApiTokenSession(request.headers)");
      expect(route).not.toContain("getApiSession");
    }
  });
});
