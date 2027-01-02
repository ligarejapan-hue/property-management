import type { CompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import type { DealCalc } from "../../calc/deal-calc";
import type { RateTableRow } from "../../rate-tables";
import type { DealSettingsView } from "../../settings";
import type { DealPartyView, DealView } from "../../view";
import { yen } from "../../calc/format";
import { formatBankAccount } from "../../payments";
import { formatJstDateTime } from "../../datetime";
import { html, type SafeHtml } from "../html";

/** 業務書類を組み立てるのに使うもの(発行・確認の両方で同じ)。 */
export interface BusinessDocContext {
  deal: DealView;
  calc: DealCalc;
  settings: DealSettingsView;
  company: CompanyProfile;
  rateRows: RateTableRow[];
  /** 作成日(日本時間の YYYY-MM-DD)。 */
  today: string;
  /** 取引の設定のロゴ・角印(data: の URL)。 */
  logo: string | null;
  seal: string | null;
  /** 取引の営業担当・業務担当の名前(書類確認書の頭・無ければ「—」)。 */
  staff?: { sales: string | null; ops: string | null };
  /** 物件の謄本(全部事項)の登記の現況(書類確認書だけ・名前は入れない・計画 段5c-2)。 */
  registry?: { activeRights: number; caution: string | null };
  /** お客様の提出ですべて受領になった項目(書類確認書の確認欄に ✓ を付ける)。 */
  receivedItemIds?: ReadonlySet<string>;
}

/** Excel(値だけ)の1行。見出しは value 無し。 */
export type ValueRow = { label: string; value?: string | number | null; heading?: boolean };

/** Excel の2枚目に出す一覧の表(レントロール)。plainNumberColumns=円でない数の列(0始まり)。 */
export interface ValueTable { name: string; head: string[]; rows: (string | number | null)[][]; plainNumberColumns?: number[] }

export const DASH = "—";
export const money = (n: number | null | undefined) => (n === null || n === undefined ? DASH : `${yen(n)}円`);
export const dateJa = (ymd: string) => `${Number(ymd.slice(0, 4))}年${Number(ymd.slice(5, 7))}月${Number(ymd.slice(8, 10))}日`;
export const dateTimeJa = (iso: string | null) => (iso ? formatJstDateTime(iso) : DASH);

export const partiesOf = (deal: DealView, role: DealPartyView["role"]) => deal.parties.filter((p) => p.role === role);
/** 当事者の名前(複数は「・」でつなぐ)。いなければ null。 */
export function namesOf(ps: DealPartyView[]): string | null {
  return ps.length ? ps.map((p) => p.name).join("・") : null;
}
/**
 * 書類に出す当事者の名前(1人ずつ「様」を付けて「・」でつなぐ)。いなければ null。契約・委任の署名の欄には使わない(2026-11-24 発注者)。
 * 自社(買取再販の買主・売主)は「様」を付けず社名だけ(2027-01-02 発注者「自社は『様』なしで社名だけ。宛名の行も同じ」)。
 */
export function honorNamesOf(ps: DealPartyView[]): string | null {
  return ps.length ? ps.map((p) => (p.isSelf ? p.name : `${p.name} 様`)).join("・") : null;
}
/** 宛名の行(「○○ 様」・自社は社名だけ)。いなければ名前を手で書く余白+様。 */
export const addresseeOf = (ps: DealPartyView[]): string => honorNamesOf(ps) ?? " 様";

/** 物件の書き方(物件名 号室・所在)。 */
export function propertyLabel(deal: DealView): string {
  const s = deal.propertySnapshot;
  const name = [s.buildingName, s.roomNo].filter(Boolean).join(" ");
  return [name, s.address].filter(Boolean).join(" / ") || DASH;
}

/** 書類の頭の表(項目と値)。値が無い行は「—」。 */
export function headTable(rows: [string, string | null][]): SafeHtml {
  return html`<table>${rows.map(([k, v]) => html`<tr><th style="width:28%">${k}</th><td>${v ?? DASH}</td></tr>`)}</table>`;
}

/**
 * 頭の表を2列で(1行に項目2つ・1ページに収める・2026-12-15 発注者)。長い値(longKeys)は1行を使う。
 * 数が奇数なら最後は1行を使う。
 */
export function headTable2(rows: [string, string | null][], longKeys: string[] = []): SafeHtml {
  const out: SafeHtml[] = [];
  const cell = (k: string, v: string | null) => html`<th style="width:15%;white-space:nowrap">${k}</th><td style="width:35%">${v ?? DASH}</td>`;
  for (let i = 0; i < rows.length; i++) {
    const [k, v] = rows[i];
    const next = rows[i + 1];
    if (longKeys.includes(k) || !next || longKeys.includes(next[0])) {
      out.push(html`<tr><th style="width:15%;white-space:nowrap">${k}</th><td colspan="3">${v ?? DASH}</td></tr>`);
      continue;
    }
    out.push(html`<tr>${cell(k, v)}${cell(next[0], next[1])}</tr>`);
    i++;
  }
  return html`<table>${out}</table>`;
}

/** 発行のときに当事者などから選ぶ値(画面の選択肢)。 */
export interface Choice { value: string; label: string }

export const LEASE_CONTRACT_LABELS: Record<string, string> = { ordinary: "普通借家", fixed_term: "定期借家" };

/** 署名・押印の欄(どの書類でも常に空欄・設計 §4.4)。賃貸の書類(承認)はこの箱。 */
export function signBox(label: string): SafeHtml {
  return html`<div style="border:1px solid #333;padding:2mm 3mm;margin-top:2mm;height:20mm;width:60mm;margin-left:auto;font-size:9pt">${label}</div>`;
}

/**
 * 署名・押印の欄を箱にせず下線だけで出す(右寄せ・文字の右に下線・端に「印」・常に空欄)。
 * 鍵受領書・委任状が使う(2026-12-15 発注者「署名・押印欄は箱にせず下線だけにして」「委任状も下線だけ」)。
 */
export function signLine(label: string): SafeHtml {
  return html`<div class="sign-line" style="display:flex;align-items:flex-end;gap:2mm;width:90mm;margin:8mm 0 0 auto;font-size:9pt"><span>${label}</span><span style="flex:1;border-bottom:1px solid #333;height:10mm"></span><span>印</span></div>`;
}

/** 取引の設定の振込先口座を1行に。銀行名が無ければ null。 */
export function bankAccountText(c: { settings: Pick<DealSettingsView, "bankAccount"> }): string | null {
  return formatBankAccount(c.settings.bankAccount);
}
