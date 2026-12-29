import ExcelJS from "exceljs";
import { YEN } from "./documents/xlsx-writer";
import { DEAL_BUSINESS_TYPE_LABELS, DEAL_STATUS_LABELS, DEAL_TRADE_SIDE_LABELS, DEFAULT_PROPERTY_KINDS, type PropertyKindDef } from "./constants";
import { receivesBrokerageFrom } from "./brokerage-paid";
import { jstDateString } from "./datetime";
import type { DealCalc } from "./calc/deal-calc";
import type { DealView } from "./view";
import type { DealListFilter } from "./list-where";

/**
 * 取引の一覧の Excel(docs/forms の「契約・決済管理表」のひな形に合わせた列・2026-12-28 発注者)。
 * 1行が1つの取引。値だけを入れる(式は入れない=保存した日の値)。文字は文字のまま入るので、数式として読まれない。
 * ひな形との違い: 「ローン特約の期日」は取引に欄が無いので出さない。チェックの欄は「決済までの段取り」の済み具合で出す
 * (段取りの項目は「取引の設定」で変えられるので、決まった9列にはしない)。仲介手数料は、取引の計算の額(手で直していればその額・税込)。
 */
export const DEAL_LIST_XLSX_MAX = 2000;
/** 「まだ済んでいない段取り」に名前を並べる数(残りは「ほか n 件」)。 */
const OPEN_LABELS_MAX = 8;

export const DEAL_LIST_XLSX_HEAD = [
  "取引番号", "物件名", "所在地", "種別", "取引の形", "売主", "買主",
  "売買価格（円）", "手付金（円）", "残代金（円）", "契約日", "決済日", "決済まで（日）",
  "仲介手数料・売主（税込・円）", "仲介手数料・買主（税込・円）", "担当", "状態",
  "段取り（済／全部）", "期限が過ぎた段取り", "次の期限", "まだ済んでいない段取り", "備考",
] as const;
const WIDTHS = [12, 26, 30, 12, 16, 20, 20, 14, 12, 14, 12, 12, 10, 14, 14, 12, 10, 10, 10, 12, 44, 20];
const YEN_COLS = [8, 9, 10, 14, 15];
const DATE_COLS = [11, 12, 20];

/**
 * 段取りの1行(対象外にしたものは渡してよい=ここで外す)。dueDate は YYYY-MM-DD。
 * preIntroduction=作った時点で期限が過ぎていた項目。段取りの画面と同じく「期限が過ぎた」には数えない(まだの作業には入れる)。
 */
export interface DealListScheduleItem { label: string; dueDate: string; completed: boolean; excluded: boolean; preIntroduction?: boolean }

export interface DealListXlsxRow {
  dealNo: string; propertyName: string; address: string; kind: string; tradeForm: string; sellers: string; buyers: string;
  price: number | null; deposit: number | null; balance: number | null;
  /** YYYY-MM-DD(日本時間)。 */
  contractOn: string | null; settlementOn: string | null; daysToSettlement: number | null;
  brokerageSeller: number | null; brokerageBuyer: number | null;
  assignee: string; status: string;
  scheduleProgress: string; scheduleOverdue: number | null; scheduleNextDue: string | null; scheduleOpen: string;
}

const utcDay = (ymd: string) => Date.parse(`${ymd}T00:00:00.000Z`);
const jstYmd = (iso: string | null) => (iso ? jstDateString(new Date(iso)) : null);

export function dealListXlsxRow(a: {
  deal: DealView; calc: DealCalc; kinds: PropertyKindDef[]; assigneeName: string | null; schedule: DealListScheduleItem[]; today: string;
}): DealListXlsxRow {
  const d = a.deal;
  const s = d.propertySnapshot;
  const names = (role: string) => d.parties.filter((p) => p.role === role).map((p) => p.name).filter(Boolean).join("、");
  const kinds = a.kinds.length ? a.kinds : DEFAULT_PROPERTY_KINDS;
  const side = d.tradeSide && d.tradeSide in DEAL_TRADE_SIDE_LABELS ? DEAL_TRADE_SIDE_LABELS[d.tradeSide as keyof typeof DEAL_TRADE_SIDE_LABELS] : null;
  const business = DEAL_BUSINESS_TYPE_LABELS[d.businessType as keyof typeof DEAL_BUSINESS_TYPE_LABELS] ?? d.businessType;
  const settlementOn = jstYmd(d.settlementAt);
  const items = a.schedule.filter((i) => !i.excluded);
  const open = items.filter((i) => !i.completed).sort((x, y) => x.dueDate.localeCompare(y.dueDate));
  const fee = (who: "seller" | "buyer") => (receivesBrokerageFrom(d, who) ? a.calc.brokerage?.incl ?? null : null);
  return {
    dealNo: d.dealNo,
    propertyName: [s.buildingName, s.roomNo].filter(Boolean).join(" "),
    address: s.address ?? "",
    kind: kinds.find((k) => k.key === d.propertyKind)?.label ?? s.propertyTypeLabel ?? "",
    tradeForm: d.businessType === "brokerage" && side ? `${business}（${side}）` : business,
    sellers: names("seller"), buyers: names("buyer"),
    price: d.price, deposit: d.deposit, balance: d.price !== null && d.deposit !== null ? d.price - d.deposit : null,
    contractOn: jstYmd(d.contractAt), settlementOn,
    daysToSettlement: settlementOn ? Math.round((utcDay(settlementOn) - utcDay(a.today)) / 86_400_000) : null,
    brokerageSeller: fee("seller"), brokerageBuyer: fee("buyer"),
    assignee: a.assigneeName ?? "",
    status: DEAL_STATUS_LABELS[d.status as keyof typeof DEAL_STATUS_LABELS] ?? d.status,
    scheduleProgress: items.length ? `${items.length - open.length}／${items.length}` : "",
    scheduleOverdue: items.length ? open.filter((i) => i.dueDate < a.today && !i.preIntroduction).length : null,
    scheduleNextDue: open[0]?.dueDate ?? null,
    scheduleOpen: [...open.slice(0, OPEN_LABELS_MAX).map((i) => i.label), ...(open.length > OPEN_LABELS_MAX ? [`ほか${open.length - OPEN_LABELS_MAX}件`] : [])].join("、"),
  };
}

/** 絞り込みの1行(何で絞った一覧かを Excel に残す)。 */
export function dealListFilterText(f: DealListFilter): string {
  const parts = [
    f.status ? `状態: ${DEAL_STATUS_LABELS[f.status]}` : null,
    f.businessType ? `事業区分: ${DEAL_BUSINESS_TYPE_LABELS[f.businessType]}` : null,
    f.assignee === "me" ? "自分の担当だけ" : f.assignee ? "担当で絞り込み" : null,
    f.q ? `探す言葉: ${f.q}` : null,
  ].filter(Boolean);
  return parts.length ? `絞り込み　${parts.join("　／　")}` : "絞り込み　なし（すべての取引）";
}

const HEAD_ROW = 4;
/** 日付のセル(Excel の日付として入れる=並べ替え・絞り込みができる)。 */
const dateCell = (ymd: string | null) => (ymd ? new Date(utcDay(ymd)) : null);

export async function buildDealListXlsx(a: { rows: DealListXlsxRow[]; today: string; filterText: string; creator: string }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = a.creator;
  const ws = wb.addWorksheet("取引の一覧", {
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${HEAD_ROW}:${HEAD_ROW}` },
    views: [{ state: "frozen", ySplit: HEAD_ROW, xSplit: 2 }],
  });
  const t = ws.getCell("A1");
  t.value = "取引の一覧（契約・決済の管理表）";
  t.font = { bold: true, size: 14 };
  ws.getCell("A2").value = `作成日 ${a.today}　／　${a.rows.length}件　／　「決済まで（日）」と段取りは、作成日の時点の値です`;
  ws.getCell("A3").value = a.filterText;
  const head = ws.getRow(HEAD_ROW);
  DEAL_LIST_XLSX_HEAD.forEach((h, i) => {
    const c = head.getCell(i + 1);
    c.value = h;
    c.font = { bold: true };
    c.alignment = { wrapText: true, vertical: "middle" };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFEFEF" } };
    ws.getColumn(i + 1).width = WIDTHS[i];
  });
  a.rows.forEach((r, i) => {
    const row = ws.getRow(HEAD_ROW + 1 + i);
    const values: (string | number | Date | null)[] = [
      r.dealNo, r.propertyName, r.address, r.kind, r.tradeForm, r.sellers, r.buyers,
      r.price, r.deposit, r.balance, dateCell(r.contractOn), dateCell(r.settlementOn), r.daysToSettlement,
      r.brokerageSeller, r.brokerageBuyer, r.assignee, r.status,
      r.scheduleProgress, r.scheduleOverdue, dateCell(r.scheduleNextDue), r.scheduleOpen, "",
    ];
    values.forEach((v, c) => {
      const cell = row.getCell(c + 1);
      cell.value = v === "" ? null : v;
      if (YEN_COLS.includes(c + 1)) cell.numFmt = YEN;
      if (DATE_COLS.includes(c + 1)) cell.numFmt = "yyyy/mm/dd";
      if (typeof v === "string") cell.alignment = { wrapText: true, vertical: "top" };
    });
  });
  ws.autoFilter = { from: { row: HEAD_ROW, column: 1 }, to: { row: HEAD_ROW + a.rows.length, column: DEAL_LIST_XLSX_HEAD.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
