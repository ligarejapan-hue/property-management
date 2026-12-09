import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { isPublicPath } from "@/proxy";
import { DOC_FILE_MAX_BYTES, DOC_PDF_UPLOAD_MAX_BYTES, docLinkExpiresAt, docLinkExpiresOn, docLinkStateOf, isDocLinkOpen, receivedChecklistItemIds } from "../constants";
import { buildDocLinkGuidance, buildMissingDocsText } from "../guidance";
import { inspectSubmittedFile } from "../inspect-file";
import { groupRequests, PUBLIC_REJECTED_TEXT, publicStatusText, renderSubmitMessage, renderSubmitPage, submitHeaders } from "../public-page";
import { docLinkHintOf } from "../catalog";
import { buildDocLinkToken, buildSubmitUrl, docLinkKey, DOC_LINK_SECRET_MIN_LENGTH, DOC_LINK_TOKEN_SOURCE, newDocLinkPublicId, verifyDocLinkToken } from "../token";
import { DIRTY_JPEG, DIRTY_PNG } from "./fixtures";

const KEY = Buffer.from("k".repeat(32));

describe("トークン", () => {
  it("作ったトークンは検証を通り、publicId が返る", () => {
    const id = newDocLinkPublicId();
    expect(verifyDocLinkToken(buildDocLinkToken(id, KEY), KEY)).toBe(id);
  });
  it("長い乱数を使う(publicId 16バイト+署名32バイト)", () => {
    const t = buildDocLinkToken(newDocLinkPublicId(), KEY);
    expect(t).toMatch(new RegExp(`^${DOC_LINK_TOKEN_SOURCE}$`));
    expect(newDocLinkPublicId()).not.toBe(newDocLinkPublicId());
  });
  it("署名の違い・別の鍵・形の違いは通らない", () => {
    const id = newDocLinkPublicId();
    const t = buildDocLinkToken(id, KEY);
    expect(verifyDocLinkToken(`${t.slice(0, -1)}${t.endsWith("A") ? "B" : "A"}`, KEY)).toBeNull();
    expect(verifyDocLinkToken(t, Buffer.from("x".repeat(32)))).toBeNull();
    for (const bad of [id, `${id}.`, `${t}/`, `../${t}`, `${t}%2e`, ""]) expect(verifyDocLinkToken(bad, KEY)).toBeNull();
  });
  it("鍵が無い・短いときは null(既定の鍵で動かない)", () => {
    expect(docLinkKey(undefined)).toBeNull();
    expect(docLinkKey("")).toBeNull();
    expect(docLinkKey(" ".repeat(40))).toBeNull();
    expect(docLinkKey("a".repeat(DOC_LINK_SECRET_MIN_LENGTH - 1))).toBeNull();
    expect(docLinkKey("a".repeat(DOC_LINK_SECRET_MIN_LENGTH))).not.toBeNull();
  });
  it("公開の URL は設定の土台から作る", () => {
    expect(buildSubmitUrl("https://x.example/", "abc")).toBe("https://x.example/submit/abc");
  });
});

describe("リンクの状態", () => {
  const now = new Date("2026-11-02T00:00:00Z");
  const base = { partyRole: "seller", party: { role: "seller", isSelf: false }, revokedAt: null, expiresAt: new Date("2026-11-03T00:00:00Z"), deal: { status: "contracted" } };
  it("有効なのは期限内・無効化なし・当事者あり・取引が動いているときだけ", () => {
    expect(isDocLinkOpen(base, now)).toBe(true);
    expect(isDocLinkOpen({ ...base, expiresAt: now }, now)).toBe(false);
    expect(isDocLinkOpen({ ...base, revokedAt: now }, now)).toBe(false);
    expect(isDocLinkOpen({ ...base, party: null }, now)).toBe(false);
    expect(isDocLinkOpen({ ...base, party: { role: "seller", isSelf: true } }, now)).toBe(false);
    expect(isDocLinkOpen({ ...base, party: { role: "buyer", isSelf: false } }, now)).toBe(false);
    expect(isDocLinkOpen({ ...base, deal: { status: "cancelled" } }, now)).toBe(false);
    expect(isDocLinkOpen({ ...base, deal: { status: "settled" } }, now)).toBe(false);
  });
  it("状態の名前", () => {
    expect(docLinkStateOf(base, now)).toBe("active");
    expect(docLinkStateOf({ ...base, expiresAt: new Date("2026-11-01T00:00:00Z") }, now)).toBe("expired");
    expect(docLinkStateOf({ ...base, revokedAt: now }, now)).toBe("revoked");
    expect(docLinkStateOf({ ...base, party: null, revokedAt: now }, now)).toBe("party_changed");
    expect(docLinkStateOf({ ...base, party: { role: "buyer", isSelf: false } }, now)).toBe("party_changed");
  });
  it("期限は日本時間の日の終わりまで。文面の日付と実際に切れる時刻がそろう", () => {
    // 日本時間 11/1 10:00 に 14 日で発行 → 11/15 いっぱい使える。
    const expires = docLinkExpiresAt(new Date("2026-11-01T01:00:00Z"), 14);
    expect(expires.toISOString()).toBe("2026-11-15T15:00:00.000Z");
    expect(docLinkExpiresOn(expires)).toBe("2026-11-15");
    const open = { ...base, expiresAt: expires };
    expect(isDocLinkOpen(open, new Date("2026-11-15T14:59:59Z"))).toBe(true);
    expect(isDocLinkOpen(open, new Date("2026-11-15T15:00:00Z"))).toBe(false);
    // 日本時間の 0 時台(UTC では前の日)でも日本時間の日で数える。
    expect(docLinkExpiresOn(docLinkExpiresAt(new Date("2026-10-31T15:30:00Z"), 14))).toBe("2026-11-15");
  });
  it("画像は白で塗ってから描く(透明な部分が黒くならない)", () => {
    const html = renderSubmitPage({ companyName: "x", nonce: "N", requests: [] });
    expect(html.indexOf("fillRect")).toBeGreaterThan(-1);
    expect(html.indexOf("fillRect")).toBeLessThan(html.indexOf("drawImage"));
  });
  it("書類確認書の ✓ は、同じ項目の依頼がすべて受領のときだけ", () => {
    const ids = receivedChecklistItemIds([
      { checklistItemId: "a", status: "received" }, { checklistItemId: "a", status: "submitted" },
      { checklistItemId: "b", status: "received" }, { checklistItemId: "b", status: "received" },
      { checklistItemId: "c", status: "pending" },
    ]);
    expect([...ids]).toEqual(["b"]);
  });
});

describe("保存前の検査(サーバー側で必ず通す)", () => {
  it("JPEG は EXIF やコメントを取り除いてから返す", () => {
    expect(DIRTY_JPEG.includes(Buffer.from("Exif"))).toBe(true);
    const r = inspectSubmittedFile(DIRTY_JPEG);
    if (!r.ok) throw new Error(r.reason);
    expect(r.mimeType).toBe("image/jpeg");
    expect(r.ext).toBe("jpg");
    expect(r.buffer.includes(Buffer.from("Exif"))).toBe(false);
    expect(r.buffer.includes(Buffer.from("試験 太郎"))).toBe(false);
  });
  it("PNG のテキストも取り除く", () => {
    const r = inspectSubmittedFile(DIRTY_PNG);
    if (!r.ok) throw new Error(r.reason);
    expect(r.mimeType).toBe("image/png");
    expect(r.buffer.includes(Buffer.from("GPS"))).toBe(false);
  });
  it("PDF は種類だけ確かめて、そのまま返す", () => {
    const pdf = Buffer.from("%PDF-1.7\nbody");
    const r = inspectSubmittedFile(pdf);
    if (!r.ok) throw new Error(r.reason);
    expect(r.mimeType).toBe("application/pdf");
    expect(r.buffer.equals(pdf)).toBe(true);
  });
  it.each([
    ["HTML", Buffer.from("<html><script>alert(1)</script></html>")],
    ["SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ["HEIC", Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic")])],
    ["ZIP", Buffer.from("PK\u0003\u0004xxxx")],
    ["空", Buffer.alloc(0)],
  ])("%s は断る", (_n, buf) => {
    expect(inspectSubmittedFile(buf)).toEqual({ ok: false, reason: "unsupported" });
  });
  it("8MB を超える PDF は通す(このあと縮める)。30MB を超える PDF は断る", () => {
    const big = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(DOC_FILE_MAX_BYTES)]);
    const r = inspectSubmittedFile(big);
    if (!r.ok) throw new Error(r.reason);
    expect(r.mimeType).toBe("application/pdf");
    expect(r.buffer.equals(big)).toBe(true);
    expect(inspectSubmittedFile(Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(DOC_PDF_UPLOAD_MAX_BYTES)]))).toEqual({ ok: false, reason: "too_large" });
  });
  it("PDF 以外は今までどおり 8MB を超えれば断る", () => {
    expect(inspectSubmittedFile(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(DOC_FILE_MAX_BYTES)]))).toEqual({ ok: false, reason: "too_large" });
  });
  it("JPEG の頭だけで中身が壊れているものは保存しない", () => {
    expect(inspectSubmittedFile(Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]))).toEqual({ ok: false, reason: "malformed" });
  });
});

describe("お客様のページの HTML", () => {
  const hint = docLinkHintOf("s_bring_id");
  const LOGO = "data:image/png;base64,iVBORw0KGgo=";
  const html = renderSubmitPage({
    companyName: "試験<不動産>", companyTel: "03-0000-0000", logo: LOGO, nonce: "NONCE",
    requests: [
      { id: "r1", label: "写真付き身分証明書", status: "pending", fileCount: 0, hint },
      { id: "r2", label: "住民票", status: "submitted", fileCount: 2 },
      { id: "r3", label: "印鑑証明書", status: "received", fileCount: 1 },
      { id: "r4", label: "実<印>", status: "rejected", fileCount: 0 },
    ],
  });
  it("会社名・書類名・提出状況を出し、文字を無害化する", () => {
    expect(html).toContain("試験&lt;不動産&gt;");
    expect(html).toContain("実&lt;印&gt;");
    expect(html).toContain("届きました(2点)・担当者が確認します");
    expect(html).toContain("確認しました");
    expect(html).toContain("もう一度お送りください。くわしくは担当者からご連絡します。");
    expect(html).not.toContain("担当者からのご連絡をご確認ください");
  });
  it("差し戻しの文は言い切らない・理由を送ったとは書かない(2026-12-09)。電話番号が出ているときだけ電話を指す", () => {
    expect(publicStatusText("rejected", 0)).toBe(PUBLIC_REJECTED_TEXT);
    expect(html).not.toMatch(/LINE|メールでお送りしています/);
    expect(html).toContain('<p class="ng-note">届いていないときは、下の電話番号までお問い合わせください。</p>');
    // ページの中の書き換え(送ったあと)も同じ文を使う
    expect(html).toContain(`REJECTED=${JSON.stringify(PUBLIC_REJECTED_TEXT)}`);
    const noTel = renderSubmitPage({ companyName: "試験", companyTel: " ", nonce: "N", requests: [{ id: "x", label: "住民票", status: "rejected", fileCount: 0 }] });
    expect(noTel).toContain("届いていないときは、担当者までお問い合わせください。");
    expect(noTel).not.toContain("下の電話番号");
    const noRejected = renderSubmitPage({ companyName: "試験", companyTel: "03-0000-0000", nonce: "N", requests: [{ id: "x", label: "住民票", status: "pending", fileCount: 0 }] });
    expect(noRejected).not.toContain('<p class="ng-note">');
  });
  it("状態ごとの文言(差し戻しの理由は出さない)", () => {
    expect(publicStatusText("pending", 0)).toBe("未提出");
    expect(publicStatusText("submitted", 0)).toBe("届きました・担当者が確認します");
    expect(publicStatusText("submitted", 3)).toBe("届きました(3点)・担当者が確認します");
    expect(publicStatusText("received", 1)).toBe("確認しました");
  });
  it("差し戻し → まだ → お送りいただいた の順に並べる(差し戻しをいちばん上・2026-11-20)", () => {
    const order = ["もう一度お送りください", "ご提出をお願いする書類", "お送りいただいた書類"].map((t) => html.indexOf(t));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html.indexOf('data-id="r4"')).toBeLessThan(html.indexOf('data-id="r1"'));
    expect(html.indexOf('data-id="r1"')).toBeLessThan(html.indexOf('data-id="r2"'));
    expect(groupRequests([{ id: "a", label: "x", status: "pending", fileCount: 0 }]).map((g) => g.key)).toEqual(["todo"]);
  });
  it("進み具合: 提出済み=届いた+確認済み(差し戻しは数えない)。状態ごとの数", () => {
    expect(html).toContain('<b id="pn">2</b>点 提出済み <span class="of">／ 4点中</span>');
    expect(html).toContain('<span class="chip rejected">もう一度お願い 1</span><span class="chip pending">未提出 1</span><span class="chip submitted">確認中 1</span><span class="chip received">確認済み 1</span>');
    expect(html).toContain('<div class="done" id="done" hidden>');
  });
  it("隠す指定(hidden)は、枠の見た目の指定より強く効く(「すべてご提出いただきました」が最初から見えない・内部レビュー)", () => {
    expect(html).toContain("[hidden]{display:none!important}");
  });
  it("複数ファイルの送信中は、全部送り終えるまで送信中のまま(1枚ごとに解かない・内部レビュー)", () => {
    expect(html).not.toMatch(/busy\(doc,false\);row\(/);
    expect(html).toContain("busy(doc,false)},function(e){busy(doc,false);");
  });
  it("まだ・差し戻しが無ければ「すべてご提出いただきました」を出す", () => {
    const done = renderSubmitPage({ companyName: "試験不動産", nonce: "N", requests: [
      { id: "a", label: "住民票", status: "submitted", fileCount: 1 }, { id: "b", label: "実印", status: "received", fileCount: 1 },
    ] });
    expect(done).toContain('<div class="done" id="done">');
    expect(done).toContain("すべてご提出いただきました");
    expect(done).toContain('<b id="pn">2</b>点 提出済み');
  });
  it("写真付き身分証明書だけ、使える書類の一言と撮り方の注意(免許証は表裏・パスポートは顔写真・マイナンバーは隠す)", () => {
    expect(html).toContain("運転免許証・マイナンバーカード・パスポートなど（法務局や住宅ローンの手続きに使えるもの）");
    expect(html).toContain("<li>運転免許証は表と裏の両方</li>");
    expect(html).toContain("<li>パスポートは顔写真が載っているページ</li>");
    expect(html).toContain("<li>マイナンバーカードは表面だけ。裏面の番号（マイナンバー）は写さないか、隠してください</li>");
    expect(html.match(/class="howto"/g)?.length).toBe(1);
  });
  it("撮影とファイル選択は同じ大きさで、確認しました の書類には出さない(届いた書類には残す)", () => {
    expect(html).toContain('capture="environment"');
    expect(html).toContain('accept="image/*,application/pdf"');
    expect(html.match(/capture="environment"/g)?.length).toBe(3);
    expect(html).toContain("足りないページがあれば、追加で送れます");
    expect(html).toMatch(/label\.btn\{[^}]*min-height:52px/);
  });
  it("文言は「圧縮」。画面の上限は写真 8MB・PDF 30MB(2026-11-06)", () => {
    expect(html).toContain("写真とPDFを送れます。PDFは30MBまでです。大きいファイルは自動で圧縮します。");
    expect(html).toContain("送信しています…(大きいPDFは圧縮するため、1〜2分かかることがあります)");
    expect(html).not.toContain("縮め");
    expect(html).not.toContain("小さく");
    expect(html).toContain(`var MAX=${DOC_FILE_MAX_BYTES},PDF_MAX=${DOC_PDF_UPLOAD_MAX_BYTES},`);
    expect(html).toContain("(isPdf(f)?PDF_MAX:MAX)");
  });
  it("開いたときの動きは、動きを減らす設定では止める", () => {
    expect(html).toContain("@keyframes rise");
    expect(html).toMatch(/@media \(prefers-reduced-motion:reduce\)\{[^}]*\.doc\{animation:none\}/);
  });
  it("いちばん下に会社のロゴ(埋め込み)と会社名・電話", () => {
    expect(html).toContain(`<img src="${LOGO}" alt="試験&lt;不動産&gt;">`);
    expect(html).toContain('<a href="tel:03-0000-0000"'.replace("03-0000-0000", "0300000000"));
    expect(html).toContain(">03-0000-0000</a>");
    const none = renderSubmitPage({ companyName: "試験", nonce: "N", requests: [] });
    expect(none).not.toMatch(/<img\b/);
    expect(none).not.toContain("お問い合わせ");
  });
  it("ロゴは PNG・JPEG の埋め込みだけ(外の URL・ほかの形は出さない)", () => {
    for (const bad of ["https://evil.example/logo.png", "data:image/svg+xml;base64,PHN2Zz4=", "javascript:alert(1)", 'data:image/png;base64,AAA" onerror="x']) {
      expect(renderSubmitPage({ companyName: "試験", logo: bad, nonce: "N", requests: [] })).not.toMatch(/<img\b/);
    }
  });
  it("外部の読み込みがなく、ファイルへのリンクもない(画像は埋め込みだけ・リンクは電話だけ)", () => {
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<link\b/);
    for (const m of html.matchAll(/<img\b[^>]*src="([^"]*)"/g)) expect(m[1]).toMatch(/^data:image\/(png|jpeg);base64,/);
    for (const m of html.matchAll(/<a\b[^>]*href="([^"]*)"/g)) expect(m[1]).toMatch(/^tel:[0-9+]+$/);
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).toContain('<meta name="robots" content="noindex');
  });
  it("埋め込んだスクリプトが JavaScript として読める(壊れると送信が無言で止まる)", () => {
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts.length).toBe(1);
    expect(() => new Function(scripts[0])).not.toThrow();
  });
  it("使えないリンクの画面も外部を読まない", () => {
    expect(renderSubmitMessage("x")).not.toMatch(/https?:\/\//);
  });
  it("応答ヘッダ(画像は埋め込みと描き直しだけ)", () => {
    const h = submitHeaders("text/html; charset=utf-8", "N");
    expect(h["Referrer-Policy"]).toBe("no-referrer");
    expect(h["Cache-Control"]).toBe("no-store");
    expect(h["X-Robots-Tag"]).toContain("noindex");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    const csp = h["Content-Security-Policy"];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("img-src blob: data:;");
    expect(csp).toContain("script-src 'nonce-N'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/https?:|unsafe-inline|\*/);
    expect(submitHeaders("application/json")["Content-Security-Policy"]).not.toContain("script-src");
  });
});

describe("next.config の全体ヘッダ", () => {
  it("/submit/ の Referrer-Policy は no-referrer(全体の指定のあとで上書きする)", async () => {
    const { default: config } = await import("../../../../../next.config");
    const rules = await (config.headers as () => Promise<{ source: string; headers: { key: string; value: string }[] }[]>)();
    const submit = rules.findIndex((r) => r.source === "/submit/:path*");
    expect(submit).toBeGreaterThan(rules.findIndex((r) => r.source === "/:path*"));
    expect(rules[submit].headers).toEqual([{ key: "Referrer-Policy", value: "no-referrer" }]);
  });
});

describe("再案内の文面", () => {
  const requests = [
    { label: "本人確認書類", status: "pending", rejectReason: null },
    { label: "住民票", status: "rejected", rejectReason: "文字が読めません" },
    { label: "印鑑証明書", status: "received", rejectReason: null },
    { label: "実印", status: "submitted", rejectReason: null },
  ];
  it("足りない書類=未提出と差し戻しだけ(理由つき・行頭は〇)", () => {
    // 行頭は「〇」(2026-11-20 発注者)。
    expect(buildMissingDocsText(requests)).toBe("〇本人確認書類\n〇住民票(再提出:文字が読めません)");
    expect(buildMissingDocsText(requests.slice(2))).toBeNull();
  });
  it("リンクと期限が入る", () => {
    const t = buildDocLinkGuidance({ partyName: "試験 太郎", companyName: "試験不動産", url: "https://x/submit/t", expiresOn: "2026-11-15", requests });
    expect(t).toContain("試験 太郎 様");
    expect(t).toContain("https://x/submit/t");
    expect(t).toContain("2026年11月15日");
    expect(t).toContain("文字が読めません");
    expect(t).toContain("【お願いしたい書類】\n〇本人確認書類\n〇住民票(再提出:文字が読めません)");
    expect(t).not.toMatch(/^・/m);
  });
});

describe("公開の道", () => {
  it("/submit/ だけを公開にする", () => {
    expect(isPublicPath("/submit/abc")).toBe(true);
    expect(isPublicPath("/submit")).toBe(false);
    expect(isPublicPath("/submissions")).toBe(false);
    expect(isPublicPath("/api/deals/x/doc-links")).toBe(false);
  });
});

describe("nginx の見本", () => {
  const conf = readFileSync(path.join(process.cwd(), "deploy/nginx/property-management.conf.example"), "utf8").replace(/\r\n/g, "\n");
  const https = conf.slice(conf.indexOf("# HTTPS"));
  const m = /location ~ "(\^\/submit\/[^"]+)" \{([\s\S]*?)\n {4}\}\n {4}location \/submit\/ \{([\s\S]*?)\n {4}\}/.exec(https);
  if (!m) throw new Error("/submit/ の location が見本にない");
  const [, locationRe, body, fallback] = m;
  const uriCheck = /if \(\$request_uri !~ "([^"]+)"\)/.exec(body)?.[1];
  const token = buildDocLinkToken(newDocLinkPublicId(), KEY);

  it("トークンの形がアプリと同じ", () => {
    expect(locationRe).toBe(`^/submit/${DOC_LINK_TOKEN_SOURCE}(/upload)?$`);
    expect(uriCheck).toBe(`^/submit/${DOC_LINK_TOKEN_SOURCE}(/upload)?(\\?.*)?$`);
  });
  it("トークンの道と提出の道だけを通す", () => {
    const re = new RegExp(locationRe);
    expect(re.test(`/submit/${token}`)).toBe(true);
    expect(re.test(`/submit/${token}/upload`)).toBe(true);
    for (const bad of ["/submit/", "/submit/abc", `/submit/${token}/`, `/submit/${token}/other`, `/submit/${token}/upload/x`, "/api/deals", "/uploads/x", `/x/submit/${token}`]) {
      expect(re.test(bad), bad).toBe(false);
    }
  });
  it("送られたままの URL に ../ や %2e や %2f があれば通さない", () => {
    const re = new RegExp(uriCheck as string);
    expect(re.test(`/submit/${token}`)).toBe(true);
    expect(re.test(`/submit/${token}/upload`)).toBe(true);
    expect(re.test(`/submit/${token}?x=1`)).toBe(true);
    for (const bad of [
      `/api/secret/../../submit/${token}`, `/api/secret/..%2f..%2fsubmit/${token}`, `/api/secret/%2e%2e/%2e%2e/submit/${token}`,
      `/submit/${token}/../../api/x`, `/submit/${token}/%2e%2e/upload`, `/submit/${token}%2Fupload`, `/submit/%2e%2e/${token}`, `/submit//${token}`,
    ]) expect(re.test(bad), bad).toBe(false);
  });
  it("アプリへ渡すのは正規化した道だけ・ログに残さない・実 IP を渡す・本文は 32MB まで(PDF 30MB+上乗せ・2026-11-06)", () => {
    expect(body).toContain("proxy_pass         http://127.0.0.1:3000$uri;");
    expect(body).toContain("access_log off;");
    expect(body).toContain("error_log /dev/null crit;");
    expect(body).toContain("proxy_set_header   X-Real-IP         $remote_addr;");
    expect(body).toContain("client_max_body_size 32m;");
    expect(body).toContain("return 404;");
  });
  it("形に合わない /submit/ は 404(前方一致に ^~ を付けない=正規表現が先に効く)", () => {
    expect(fallback).toContain("return 404;");
    expect(fallback).toContain("access_log off;");
    expect(https).not.toContain("location ^~ /submit/");
  });
});
