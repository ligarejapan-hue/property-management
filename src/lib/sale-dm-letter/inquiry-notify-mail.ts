import { NAME_CONTACT_LIKE_RE } from "./inquiry-input";
import { HIDDEN_NAME_PLACEHOLDER } from "./inquiry-list";
import { lpSpamReasonLabel } from "./lp-recaptcha-shared";

export interface InquiryNotifyFacts {
  inquiryId: string;
  submittedAt: Date;
  campaignName: string;
  dmVariantLabel: string | null;
  lpVariantLabel: string | null;
  location: string | null;
  propertyTypeLabel: string | null;
  name: string;
  phone: string;
  email: string | null;
  contactPref: string | null;
  contactTime: string | null;
  message: string | null;
  /** 申込の出どころ(設計 2026-10-20)。省略=dm(手紙のQR)。public=広告用の公開ページ・hp=HP の査定フォーム(2026-12-23)(どちらも宛先・物件・DM型・LP型が無い)。 */
  source?: "dm" | "public" | "hp";
  /** 広告用の公開ページで本人が入力した物件の所在地(任意)。PII=full のときだけ中身を出す。 */
  propertyAddress?: string | null;
  /** どの広告から来たか(utm)。full のときだけ出す。 */
  ad?: { utmSource: string | null; utmMedium: string | null; utmCampaign: string | null } | null;
  /** 営業よけ(公開ページ・2026-12-14)の「要確認」。件名の頭に【要確認】・本文に理由(決まった文だけ)。 */
  review?: { spamSuspect: boolean; spamReason: string | null; recaptchaScore: number | null } | null;
}

const PREF_LABEL: Record<string, string> = { phone: "電話", email: "メール", either: "どちらでも" };
const SUBJECT_MAX = 120;

export function formatJst(d: Date): string {
  const j = new Date(d.getTime() + 9 * 3_600_000);
  const hh = String(j.getUTCHours()).padStart(2, "0");
  const mm = String(j.getUTCMinutes()).padStart(2, "0");
  return `${j.getUTCFullYear()}年${j.getUTCMonth() + 1}月${j.getUTCDate()}日 ${hh}:${mm}`;
}

function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ");
}

// 通知メールの件名・本文(設計 §2.6)。detail は受け手ごとに呼び出し側が決める(表示権限の弱い人は minimal)。
export function buildInquiryNotifyMail(
  f: InquiryNotifyFacts,
  opts: { detail: "minimal" | "full"; appBaseUrl: string | null },
): { subject: string; text: string } {
  // HP の申込も広告ページと同じ形(宛先・物件が無い=出どころと本人が書いた所在地だけ)。
  const isPublic = f.source === "public" || f.source === "hp";
  const place = oneLine(f.location ?? "所在地不明");
  const kind = oneLine(f.propertyTypeLabel ?? "物件");
  // 広告ページからの申込は物件が無い=件名は出どころだけ(「所在地不明の物件」とは書かない)。
  const subjectBody = isPublic ? oneLine(f.campaignName) : `${place}の${kind}(${oneLine(f.campaignName)})`;
  const suspect = f.review?.spamSuspect === true;
  const subject = [...`${suspect ? "【要確認】" : ""}【査定申込】${subjectBody}`].slice(0, SUBJECT_MAX).join("");
  const full = opts.detail === "full";
  const name = !full && NAME_CONTACT_LIKE_RE.test(f.name.normalize("NFKC")) ? HIDDEN_NAME_PLACEHOLDER : oneLine(f.name);

  const lines = [
    f.source === "hp"
      ? "HP の査定フォームから査定のお申込みが届きました(HP からも通知メールが届いています)。"
      : isPublic ? "広告用のご案内ページから査定のお申込みが届きました。" : "公開LPから査定のお申込みが届きました。",
    "",
    `受付日時: ${formatJst(f.submittedAt)}`,
  ];
  if (suspect) {
    lines.splice(1, 0, `※要確認：迷惑送信の疑いがあります（${lpSpamReasonLabel(f.review?.spamReason, f.review?.recaptchaScore)}）。申込者への受付メールは送っていません。`);
  }
  if (isPublic) {
    lines.push(`出どころ: ${oneLine(f.campaignName)}`);
    // 所在地は本人の自由記述=PII と同じ扱い(minimal では有無だけ)。
    const addr = f.propertyAddress ?? null;
    lines.push(`物件の所在地: ${addr === null ? "記入なし" : full ? oneLine(addr) : "入力あり"}`);
  } else {
    lines.push(
      `キャンペーン: ${oneLine(f.campaignName)}`,
      `DM型: ${oneLine(f.dmVariantLabel ?? "-")} / LP型: ${oneLine(f.lpVariantLabel ?? "-")}`,
      `物件: ${place}の${kind}`,
    );
  }
  lines.push(`お名前: ${name}`);
  if (full) {
    if (isPublic && f.ad && (f.ad.utmSource || f.ad.utmMedium || f.ad.utmCampaign)) {
      lines.push(`経路: ${[f.ad.utmSource, f.ad.utmMedium, f.ad.utmCampaign].map((v) => (v ? oneLine(v) : "-")).join(" / ")}`);
    }
    lines.push(`電話: ${f.phone}`);
    if (f.email) lines.push(`メール: ${f.email}`);
    if (f.contactPref) lines.push(`希望の連絡方法: ${PREF_LABEL[f.contactPref] ?? "-"}`);
    if (f.contactTime) lines.push(`連絡のつきやすい時間帯: ${oneLine(f.contactTime)}`);
    if (f.message) lines.push("", "ご要望・ご質問:", f.message);
  }
  lines.push("");
  if (opts.appBaseUrl) {
    const base = opts.appBaseUrl.replace(/\/+$/, "");
    lines.push("アプリで開く:", `${base}/properties/sale-dm/inquiries?focus=${encodeURIComponent(f.inquiryId)}`);
  } else {
    lines.push("アプリの「査定の申込」からご確認ください。");
  }
  lines.push("", "※このメールは物件管理システムから自動で送っています。返信しても届きません。");
  return { subject, text: lines.join("\n") };
}
