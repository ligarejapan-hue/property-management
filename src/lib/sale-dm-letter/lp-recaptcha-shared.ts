/**
 * 広告用の公開ページ(/lp/<公開名>)の営業よけ(2026-12-14 発注者依頼)の、画面とサーバーの両方で使う定数・文言・HTML の部品。
 * **env も Google への問い合わせも持たない**(サーバー専用の部分は lp-recaptcha.ts)。管理画面(クライアント)からも読む。
 *
 * HP の査定フォーム 1.0.5 と同じ扱い:
 *  - 送信ボタンの直前にお断り文(キーの有無に関係なく公開ページには出す)。
 *  - reCAPTCHA v3 の点数が 0.5 未満 → 「要確認」で保存(成果に数えない・通知の件名に【要確認】・自動返信なし)。
 *  - 確認できない(券なし・通信エラー・キーなし等) → 通常の扱い+「reCAPTCHA未確認」の印と理由。
 *  - 右下の reCAPTCHA のマークは隠し、会社情報のすぐ下に Google の規約の一文(キーがあるときだけ)。
 */

/** 送信時に画面の JS が入れる reCAPTCHA の券の欄の名前。 */
export const LP_RECAPTCHA_TOKEN_FIELD = "lp_rc";
/** reCAPTCHA の用途名(画面の execute と、サーバーの action の照合で同じ値)。 */
export const LP_RECAPTCHA_ACTION = "lp_inquiry";
/** これ未満の点数は「要確認」。0.5 ちょうどは通常(HP と同じ)。 */
export const LP_RECAPTCHA_THRESHOLD = 0.5;

/** お断り文(HP のお問い合わせフォーム・査定フォームと同じ文言)。 */
export const LP_SALES_NOTICE_TEXT = "営業・売り込みを目的としたお問い合わせは、お断りしております。";

/** 確認できなかった理由(DB の recaptcha_unverified に入る決まった値だけ・外部由来の文字は入れない)。 */
export const LP_RECAPTCHA_UNVERIFIED_REASONS = ["no_key", "no_token", "bad_token", "network", "google_error", "wrong_action", "no_score"] as const;
export type LpRecaptchaUnverifiedReason = (typeof LP_RECAPTCHA_UNVERIFIED_REASONS)[number];

const UNVERIFIED_LABEL: Record<LpRecaptchaUnverifiedReason, string> = {
  no_key: "キーが設定されていない",
  no_token: "券なし",
  bad_token: "券の形が不正",
  network: "通信エラー",
  google_error: "Googleの判定エラー",
  wrong_action: "用途が違う券",
  no_score: "点数なし",
};

export function isLpRecaptchaUnverifiedReason(v: unknown): v is LpRecaptchaUnverifiedReason {
  return typeof v === "string" && (LP_RECAPTCHA_UNVERIFIED_REASONS as readonly string[]).includes(v);
}

/** 管理画面の表示用。知らない値は「理由不明」(DB に変な値があっても画面に生の文字を出さない)。 */
export function lpRecaptchaUnverifiedLabel(v: string | null | undefined): string {
  return isLpRecaptchaUnverifiedReason(v) ? UNVERIFIED_LABEL[v] : "理由不明";
}

/**
 * 要確認の理由(DB の spam_reason に入る決まった値だけ)。recaptcha_low=点数が低い・manual=一覧で手で要確認にした。
 * hp_* = HP の査定フォームが判定した疑い(2026-12-23): 隠し欄に入力・送信が速すぎる・入力操作なし・そのほか(理由が届かなかった)。
 */
export const LP_SPAM_REASONS = ["recaptcha_low", "manual", "hp_honeypot", "hp_too_fast", "hp_no_js", "hp_flagged"] as const;
export type LpSpamReason = (typeof LP_SPAM_REASONS)[number];

/** 点数の表示(0.1 / 0.35 / 0.9 など・末尾の 0 は落とす)。 */
export function formatLpRecaptchaScore(score: number): string {
  if (!Number.isFinite(score)) return "-";
  return score.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

/** 管理画面の表示用の要確認の理由。recaptcha_low は点数を添える(HP と同じ「reCAPTCHAの点数が低い（0.x）」)。 */
export function lpSpamReasonLabel(reason: string | null | undefined, score: number | null | undefined): string {
  if (reason === "recaptcha_low") {
    return typeof score === "number" ? `reCAPTCHAの点数が低い（${formatLpRecaptchaScore(score)}）` : "reCAPTCHAの点数が低い";
  }
  if (reason === "manual") return "手で要確認にした";
  if (reason === "hp_honeypot") return "HPの判定：隠し欄に入力";
  if (reason === "hp_too_fast") return "HPの判定：送信が速すぎる";
  if (reason === "hp_no_js") return "HPの判定：入力操作なし";
  if (reason === "hp_flagged") return "HPの判定：迷惑送信の疑い";
  return "理由不明";
}

/** サイトキーの形(英数字と _ - だけ)。違えば使わない(HTML の属性・URL に入れるため)。 */
const SITE_KEY_RE = /^[A-Za-z0-9_-]{20,100}$/;
export function isSafeRecaptchaSiteKey(v: string | null | undefined): v is string {
  return typeof v === "string" && SITE_KEY_RE.test(v);
}

/** 暗い地(デザイン案の冒頭のフォーム・ページ下の帯)の上の薄い灰色。デザイン案の CSS の変数が無いときの控え付き。 */
const ON_DARK_GRAY = "var(--on-ink-2,rgba(255,255,255,.62))";

/** 送信ボタンの直前のお断り文(小さめの灰色・公開ページだけ)。tone=dark は暗い地の上のフォーム。 */
export function lpSalesNoticeHtml(tone: "light" | "dark" = "light"): string {
  const color = tone === "dark" ? ON_DARK_GRAY : "#6b6b6b";
  return `<p class="lp-sales-note" style="margin:4px 0 10px;font-size:12.5px;line-height:1.6;color:${color}">${LP_SALES_NOTICE_TEXT}</p>`;
}

/** フォームの開始タグに足す属性(キーがあるときだけ)。画面の JS はこれがあるときだけ券を取る。 */
export function lpRecaptchaFormAttr(siteKey: string | null | undefined): string {
  return isSafeRecaptchaSiteKey(siteKey) ? ` data-rc-sitekey="${siteKey}"` : "";
}

/** head に足す読み込み(キーがあるときだけ)。右下のマークは隠す(代わりに規約の一文を出す=Google の決まり)。 */
export function lpRecaptchaHeadHtml(siteKey: string | null | undefined): string {
  if (!isSafeRecaptchaSiteKey(siteKey)) return "";
  return `<style>.grecaptcha-badge{visibility:hidden!important}</style>` +
    `<script src="https://www.google.com/recaptcha/api.js?render=${siteKey}" async defer></script>`;
}

/**
 * 会社情報のすぐ下の一文(キーがあるときだけ)。tone=light(白い地・今までの見た目の LP)/ dark(暗い帯の中・デザイン案)。
 */
export function lpRecaptchaCreditHtml(siteKey: string | null | undefined, tone: "light" | "dark"): string {
  if (!isSafeRecaptchaSiteKey(siteKey)) return "";
  const color = tone === "dark" ? ON_DARK_GRAY : "#7a766c";
  const margin = tone === "dark" ? "10px 0 0" : "10px 2px 0";
  const a = (href: string, label: string) =>
    `<a href="${href}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline">${label}</a>`;
  return `<p class="lp-rc-credit" style="margin:${margin};font-size:12px;line-height:1.6;color:${color}">` +
    `このサイトはreCAPTCHAで保護されており、Googleの${a("https://policies.google.com/privacy", "プライバシーポリシー")}と${a("https://policies.google.com/terms", "利用規約")}が適用されます。</p>`;
}
