/**
 * 画面の動きの改善 P7(M64): 通信が切れたら知らせ、つながったら消す。
 * 初版は知らせるだけ=保存を後から送り直さない・サーバーを呼ばない(2026-12-22 発注者指示)。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import NetworkNotice, { NetworkNoticeView } from "@/components/layout/network-notice";
import { NET_NOTICE_TEXT, netPhase, readOnline, subscribeOnline } from "@/lib/ui/network-status";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const code = (p: string) => read(p).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");

describe("出すものの決まり", () => {
  it("切れていれば赤、つながった直後は緑、ふだんは何も出さない", () => {
    expect(netPhase(false, false)).toBe("offline");
    expect(netPhase(false, true)).toBe("offline");
    expect(netPhase(true, true)).toBe("back");
    expect(netPhase(true, false)).toBe("online");
  });

  it("文は決まった文だけ。★「自動で送る」とは書かない(送り直しは作らない)", () => {
    expect(NET_NOTICE_TEXT.offline).toContain("通信が切れています");
    expect(NET_NOTICE_TEXT.offline).toContain("もう一度保存してください");
    expect(NET_NOTICE_TEXT.back).toBe("つながりました");
    for (const t of Object.values(NET_NOTICE_TEXT)) expect(t).not.toMatch(/自動|送ります/);
  });

  it("ブラウザが分からないときは、つながっている扱い(帯を出さない)", () => {
    expect(readOnline(undefined)).toBe(true);
    expect(readOnline({})).toBe(true);
    expect(readOnline({ onLine: true })).toBe(true);
    expect(readOnline({ onLine: false })).toBe(false);
  });

  it("切れた・つながったの合図を聞き、やめるときは両方外す", () => {
    const target = new EventTarget();
    const onChange = vi.fn();
    const stop = subscribeOnline(target, onChange);
    target.dispatchEvent(new Event("offline"));
    target.dispatchEvent(new Event("online"));
    expect(onChange).toHaveBeenCalledTimes(2);
    stop();
    target.dispatchEvent(new Event("offline"));
    target.dispatchEvent(new Event("online"));
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe("帯の見た目", () => {
  it("ふだんは閉じて中身なし。★読み上げの枠はいつも置く", () => {
    const html = renderToStaticMarkup(<NetworkNoticeView phase="online" />);
    expect(html).toContain('data-open="false"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain(NET_NOTICE_TEXT.offline);
    expect(html).not.toContain(NET_NOTICE_TEXT.back);
  });

  it("切れているときは赤い帯で知らせる", () => {
    const html = renderToStaticMarkup(<NetworkNoticeView phase="offline" />);
    expect(html).toContain('data-open="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain(NET_NOTICE_TEXT.offline);
    expect(html).toContain("bg-red-50");
  });

  it("つながった直後は緑の「つながりました」", () => {
    const html = renderToStaticMarkup(<NetworkNoticeView phase="back" />);
    expect(html).toContain('data-open="true"');
    expect(html).toContain(NET_NOTICE_TEXT.back);
    expect(html).toContain("bg-green-50");
  });

  it("サーバーでの描画では帯を出さない(つながっている扱い)", () => {
    const html = renderToStaticMarkup(<NetworkNotice />);
    expect(html).toContain('data-open="false"');
    expect(html).toContain('role="status"');
  });
});

describe("作り(ソースの確かめ)", () => {
  const notice = code("src/components/layout/network-notice.tsx");
  const lib = code("src/lib/ui/network-status.ts");

  it("★サーバーを呼ばない・定期的に確かめない・保存を送り直さない", () => {
    for (const s of [notice, lib]) {
      expect(s).not.toMatch(/\bfetch\(|XMLHttpRequest|sendBeacon|setInterval|navigator\.serviceWorker|localStorage|sessionStorage/);
    }
  });

  it("つながったあと、成功のトーストと同じ長さで消す。また切れたら待ちを取り消す", () => {
    expect(notice).toContain("setTimeout(() => setSeenOffline(false), MOTION_MS.toastLife)");
    expect(notice).toContain("return () => clearTimeout(t);");
    expect(notice).toContain("useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)");
  });

  it("伸び縮みは共通の .pm-collapse(視差効果を減らす人には動かさない)", () => {
    expect(notice).toContain('className="pm-collapse shrink-0"');
    const css = read("src/app/globals.css");
    const media = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(media).toMatch(/\.pm-collapse \{/);
  });

  it("全画面の枠のヘッダーの上に置く", () => {
    const layout = read("src/components/layout/dashboard-layout.tsx");
    expect(layout).toContain('import NetworkNotice from "./network-notice";');
    expect(layout).toMatch(/<NetworkNotice \/>\s*<Header /);
  });
});
