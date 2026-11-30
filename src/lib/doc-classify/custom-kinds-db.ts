/**
 * 作った種類(attachment_doc_kinds)を DB から引く(サーバーだけ)。
 * 決まった種類はコードの表(DOC_KINDS)、作った種類は DB。保存時の検査はここを通す。
 *
 * ⚠ロックの順番(デッドロックと食い違いを防ぐ): **物件の行 → 種類の行**。
 *   - 添付に種類を付ける経路: 物件の行をロック → `resolveKindForAssign(tx, code, { lock: true })`
 *     (種類の行を FOR SHARE で読む=名前を直している途中なら、直し終わるまで待って新しい名前で付ける)。
 *   - 種類を直す経路(admin/doc-kinds): その種類が付いた添付の物件の行を先にロック → 種類の行を
 *     FOR UPDATE → 添付を読み直し、ロックしていない物件の添付があれば 409(やり直し)。
 */
import { docKindByCode } from "./classify";
import { isCustomKindCode, isCustomKindStage, type CustomDocKind, type ResolvedDocKind } from "./custom-kinds";

/** 読むのに要る形だけ(prisma の本体・tx のどちらでも渡せる)。 */
export interface CustomKindReader {
  attachmentDocKind: {
    findMany(args: unknown): Promise<unknown>;
    findUnique(args: unknown): Promise<unknown>;
  };
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

const SELECT = { id: true, code: true, name: true, stage: true, sortOrder: true, isActive: true } as const;

export async function loadCustomKinds(db: Pick<CustomKindReader, "attachmentDocKind">): Promise<CustomDocKind[]> {
  return (await db.attachmentDocKind.findMany({
    select: SELECT,
    orderBy: [{ stage: "asc" }, { sortOrder: "asc" }, { name: "asc" }],
  })) as CustomDocKind[];
}

async function readCustomKind(db: CustomKindReader, code: string, lock: boolean): Promise<CustomDocKind | null> {
  if (!lock) {
    return (await db.attachmentDocKind.findUnique({ where: { code }, select: SELECT })) as CustomDocKind | null;
  }
  const rows = await db.$queryRaw<
    { id: string; code: string; name: string; stage: string; sort_order: number; is_active: boolean }[]
  >`
    SELECT id, code, name, stage, sort_order, is_active
    FROM attachment_doc_kinds
    WHERE code = ${code}
    FOR SHARE
  `;
  const r = rows[0];
  return r
    ? { id: r.id, code: r.code, name: r.name, stage: r.stage, sortOrder: r.sort_order, isActive: r.is_active }
    : null;
}

/**
 * 添付に付ける種類を引く。決まった種類 → 作った種類。
 * - 知らない code は null(=「知らない種類です」)。
 * - 使わない種類は新しく付けられない(null)。ただし今その添付に付いている種類(`currentCode`)を
 *   保存し直すとき(「確定」)は通す。
 * - `lock`: tx の中で物件の行をロックしたあとに呼ぶとき true(種類の行を FOR SHARE で読む)。
 */
export async function resolveKindForAssign(
  db: CustomKindReader,
  code: string,
  opts: { currentCode?: string | null; lock?: boolean } = {},
): Promise<ResolvedDocKind | null> {
  const fixed = docKindByCode(code);
  if (fixed) return { code: fixed.code, label: fixed.label, stage: fixed.stage };
  if (!isCustomKindCode(code)) return null;
  const row = await readCustomKind(db, code, opts.lock === true);
  if (!row || !isCustomKindStage(row.stage)) return null;
  if (!row.isActive && opts.currentCode !== code) return null;
  return { code: row.code, label: row.name, stage: row.stage };
}

export const UNKNOWN_KIND_MESSAGE = "知らない種類か、使わないことにした種類です。一覧を読み直して選び直してください";
