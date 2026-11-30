/**
 * 人が作った添付ファイルの種類(2026-11-30 発注者「種類を新しく作れるように」)の純関数。
 * 画面からもサーバーからも使う(DB は触らない)。DB を引くのは custom-kinds-db.ts。
 *
 * - 決まった種類(DOC_KINDS)のあとに、作った種類を段階ごとに並べる。
 * - 本人確認(identity)の段階には作れない(本人確認は code で開ける人を絞っているため)。
 * - 自動判別では使わない(人が選ぶだけ)。
 * - 使わない種類(isActive=false)は選ぶ一覧から消えるが、付いている添付の名前は出し続ける。
 */
import { DOC_KINDS, DOC_STAGES, docKindByCode, type DocStageCode } from "./classify";
import { sanitizeSegment } from "./title";

export const CUSTOM_KIND_PREFIX = "custom_";

/** 作った種類に選べる段階(①〜⑤)。本人確認は入れない。 */
export const CUSTOM_KIND_STAGES = ["pre_contract", "management", "contract", "settlement", "rental"] as const;
export type CustomKindStage = (typeof CUSTOM_KIND_STAGES)[number];

export const CUSTOM_KIND_NAME_MAX = 30;

export interface CustomDocKind {
  id: string;
  code: string;
  name: string;
  stage: string;
  sortOrder: number;
  isActive: boolean;
}

/** 種類を1つに引いた形(決まった種類・作った種類とも)。 */
export interface ResolvedDocKind {
  code: string;
  label: string;
  stage: DocStageCode;
}

export function isCustomKindCode(code: string | null | undefined): boolean {
  return typeof code === "string" && code.startsWith(CUSTOM_KIND_PREFIX);
}

export function isCustomKindStage(stage: unknown): stage is CustomKindStage {
  return typeof stage === "string" && (CUSTOM_KIND_STAGES as readonly string[]).includes(stage);
}

/** 前後の空白(全角も)を除く。 */
export function trimKindName(raw: string): string {
  return raw.replace(/^[\s　]+|[\s　]+$/g, "");
}

/**
 * 名前の確かめ: 前後の空白を除いて1〜30文字・制御文字なし。
 * ⚠文字数は「文字」で数える(外字のような2単位の字も1文字・DB の char_length と同じ)。
 */
export function checkCustomKindName(raw: unknown): { ok: true; name: string } | { ok: false; reason: string } {
  if (typeof raw !== "string") return { ok: false, reason: "種類の名前を入れてください" };
  const name = trimKindName(raw);
  if (name === "") return { ok: false, reason: "種類の名前を入れてください" };
  if ([...name].length > CUSTOM_KIND_NAME_MAX) {
    return { ok: false, reason: `種類の名前は${CUSTOM_KIND_NAME_MAX}文字までです` };
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) return { ok: false, reason: "種類の名前に使えない文字があります" };
  return { ok: true, name };
}

/** 決まった種類に、同じ段階・同じ名前があるか。 */
export function conflictsWithFixedKind(stage: string, name: string): boolean {
  return DOC_KINDS.some((k) => k.stage === stage && k.label === name);
}

/** 作った種類の中に、同じ段階・同じ名前があるか(使わない種類も含む・発注者決定 2026-11-30)。 */
export function conflictsWithCustomKind(
  customs: readonly Pick<CustomDocKind, "id" | "stage" | "name">[],
  stage: string,
  name: string,
  exceptId?: string,
): boolean {
  return customs.some((k) => k.id !== exceptId && k.stage === stage && k.name === name);
}

/** 種類 code を名前と段階に引く(決まった種類 → 作った種類)。知らない code は null。 */
export function resolveDocKind(
  code: string | null | undefined,
  customs: readonly CustomDocKind[],
): ResolvedDocKind | null {
  if (!code) return null;
  const fixed = docKindByCode(code);
  if (fixed) return { code: fixed.code, label: fixed.label, stage: fixed.stage };
  const c = customs.find((k) => k.code === code);
  if (!c || !isCustomKindStage(c.stage)) return null;
  return { code: c.code, label: c.name, stage: c.stage };
}

export function docKindLabel(code: string | null | undefined, customs: readonly CustomDocKind[]): string | null {
  return resolveDocKind(code, customs)?.label ?? null;
}

/** 作った種類の並び: 並び順 → 名前。 */
export function sortCustomKinds<T extends Pick<CustomDocKind, "sortOrder" | "name">>(kinds: readonly T[]): T[] {
  return [...kinds].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "ja"));
}

export interface KindOptionGroup {
  stage: DocStageCode;
  label: string;
  options: { code: string; label: string; inactive?: boolean }[];
}

/**
 * 選ぶ一覧の段階ごとの並び: 決まった種類 → 作った種類(使うものだけ・並び順)。
 * `currentCode` が使わない種類なら、その段階の最後に残す(今付いている種類が一覧から消えて
 * 「その他」に見えないように)。`excludeFixed` は一覧に出さない決まった種類(元のファイルなど)。
 */
export function kindOptionGroups(
  customs: readonly CustomDocKind[],
  opts: { currentCode?: string | null; excludeFixed?: readonly string[] } = {},
): KindOptionGroup[] {
  const exclude = new Set(opts.excludeFixed ?? []);
  return DOC_STAGES.map((stage) => {
    const fixed = DOC_KINDS.filter((k) => k.stage === stage.code && !exclude.has(k.code)).map((k) => ({
      code: k.code,
      label: k.label,
    }));
    const mine = sortCustomKinds(customs.filter((k) => k.stage === stage.code && k.isActive)).map((k) => ({
      code: k.code,
      label: k.name,
    }));
    const current = customs.find((k) => k.code === opts.currentCode && !k.isActive && k.stage === stage.code);
    const tail = current ? [{ code: current.code, label: `${current.name}(使わない種類)`, inactive: true }] : [];
    return {
      stage: stage.code,
      label: stage.short ? `${stage.short} ${stage.label}` : stage.label,
      options: [...fixed, ...mine, ...tail],
    };
  });
}

/** 名前を直したとき、そろえた名前(`種類_物件名号室_YYYYMMDD.拡張子`)の頭の種類の部分を差し替える。 */
export function retitleForRenamedKind(
  docTitle: string | null,
  oldName: string,
  newName: string,
): string | null {
  if (!docTitle) return null;
  const oldHead = `${sanitizeSegment(oldName)}_`;
  if (!docTitle.startsWith(oldHead)) return null;
  return `${sanitizeSegment(newName)}_${docTitle.slice(oldHead.length)}`;
}
