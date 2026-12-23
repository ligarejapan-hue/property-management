/**
 * 画面の動きの改善 P7(M44・2026-12-23 発注者承認): ベルを開いただけでは既読にしない。
 * 押した通知だけを既読にして件数を減らし、読んだものは薄く出す。
 * 通知はこの端末(ブラウザ)に保存したまま=新しいテーブル・API は足さない。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NotificationPanel, type NotificationPanelItem } from "@/components/ui/notification-panel";
import { toPanelItem } from "@/components/notifications/header-bell";
import { markNoticeRead, unreadNoticeCount, type Notice } from "@/lib/notifications/notice-store";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const code = (p: string) => read(p).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");

const n = (id: string, over: Partial<Notice> = {}): Notice => ({
  id,
  kind: "inquiry_new",
  tag: `t-${id}`,
  message: "新しい査定の申込があります",
  at: 1_800_000_000_000,
  read: false,
  ...over,
});

describe("1件だけ既読にする決まり", () => {
  it("押した1件だけ既読になり、件数が1つ減る", () => {
    const list = [n("a"), n("b"), n("c")];
    const next = markNoticeRead(list, "b");
    expect(next.map((x) => x.read)).toEqual([false, true, false]);
    expect(unreadNoticeCount(next)).toBe(2);
    // 元の配列は変えない
    expect(list[1].read).toBe(false);
  });

  it("もう既読・見つからないときは同じ配列を返す(書き直さない)", () => {
    const list = [n("a", { read: true }), n("b")];
    expect(markNoticeRead(list, "a")).toBe(list);
    expect(markNoticeRead(list, "zzz")).toBe(list);
  });
});

describe("一覧の見た目", () => {
  it("未確認かどうかは通知の既読の印そのもの(開いたときの控えは使わない)", () => {
    const now = new Date(1_800_000_000_000);
    expect(toPanelItem(n("a"), now).unread).toBe(true);
    expect(toPanelItem(n("a", { read: true }), now).unread).toBe(false);
  });

  const item = (over: Partial<NotificationPanelItem>): NotificationPanelItem => ({
    id: "a",
    icon: "inbox",
    tone: "indigo",
    message: "新しい査定の申込があります",
    meta: "14:32",
    unread: true,
    ...over,
  });
  const panel = (items: NotificationPanelItem[]) =>
    renderToStaticMarkup(
      createElement(NotificationPanel, {
        items,
        permission: "granted",
        deviceLabel: "この PC",
        onMarkAllRead: () => {},
        onItemClick: () => {},
        onRequestPermission: () => {},
      }),
    );

  it("未確認は背景の色と点、既読は文字を薄く出す", () => {
    const html = panel([item({ id: "u", unread: true }), item({ id: "r", unread: false, message: "読んだ通知" })]);
    expect(html).toContain('data-read="false"');
    expect(html).toContain('data-read="true"');
    const readRow = html.slice(html.indexOf('data-read="true"'));
    expect(readRow).toMatch(/text-gray-500[^"]*"[^>]*>読んだ通知/);
    expect(html.match(/aria-label="未確認"/g)?.length).toBe(1);
  });
});

describe("作り(ソースの確かめ)", () => {
  const bell = code("src/components/notifications/header-bell.tsx");
  const provider = code("src/components/notifications/notice-provider.tsx");

  it("★ベルを開いただけでは既読にしない", () => {
    const toggle = bell.slice(bell.indexOf("const toggle = () => {"), bell.indexOf("const now = new Date();"));
    expect(toggle).not.toContain("markAllRead");
    expect(toggle).not.toContain("markRead");
    expect(bell).not.toContain("setHighlight");
  });

  it("押した1件を既読にし、開く画面が無い通知は一覧を閉じない", () => {
    const click = bell.slice(bell.indexOf("onItemClick={(item) => {"), bell.indexOf("onRequestPermission"));
    expect(click).toContain("markRead(item.id);");
    expect(click).toMatch(/if \(!item\.href\) return;\s*setOpen\(false\);/);
  });

  it("★1件の既読も、後片付けのあったタブからは書き換えない・ほかのタブと順に書く", () => {
    expect(provider).toMatch(
      /const markRead = useCallback\(\(id: string\) => \{\s*withNoticeLock\(\(\) => \{\s*if \(switchedRef\.current \|\| readSwitchMark\(\) !== switchMarkRef\.current\) return;\s*const list = loadNotices\(Date\.now\(\)\);\s*const next = markNoticeRead\(list, id\);\s*if \(next !== list\) saveNotices\(next\);/,
    );
  });

  it("サーバーを呼ばない(端末の中だけ)", () => {
    expect(bell).not.toMatch(/\bfetch\(/);
    const store = code("src/lib/notifications/notice-store.ts");
    expect(store).not.toMatch(/\bfetch\(/);
  });
});
