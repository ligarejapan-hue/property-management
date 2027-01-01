/**
 * 謄本の名義の確認(2026-11-08 発注者依頼): 比べて結果を残す・「このままでよい」・DM を戻す。
 *
 * ⚠表 registry_owner_checks には**結果と判断だけ**を残す(氏名・住所は保存しない)。
 * ⚠ロックの順序は 物件の行 → 結果の行(所有者の付け外しも物件の行を先に押さえ、
 *   トリガーが結果の行を書く=同じ順)。結果を書く前に物件の行を押さえ、結果の行を押さえてから
 *   今の所有者の氏名を読み直す(読んだあとに付け外しされて古い結果で「同じ」にしないため)。
 * ⚠残る小さな隙: 結果の行がまだ無い物件を**初めて**比べる瞬間に、別の処理が氏名の変更や謄本の
 *   削除をまだ確定していないと、トリガーは行が無いので印を立てられない(古い氏名で確定しうる)。
 *   所有者の行まで押さえると「所有者 → 物件」の順の窓口と逆順になり互いに待ち合うため、
 *   押さえない(初回の全件比べの最中に同じ物件の氏名を直す、という重なりだけで起きる)。
 */
import { findPropertiesWithAgentNameOwners, type AgentNameExclusionTx } from "@/lib/dm-batch/agent-name-exclusion";
import prisma from "@/lib/prisma";
import { ApiError, getUserPermissions } from "@/lib/api-helpers";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { lockPropertyRecordForWrite, lockPropertyRow } from "@/lib/property-record-guard";
import {
  attachmentChangedError,
  findLatestOwnerRegistryAttachment,
  loadLatestRegistryText,
  ownersChangedError,
  processArgsForRegistry,
  REGISTRY_OWNER_REVIEW_ORDER,
  registryEntryRowsOf,
  replaceRegistryOwnersOnProperty,
  type ReplaceTx,
} from "@/lib/registry-owner-apply/apply";
import { processRegistryPdf } from "@/lib/registry-pdf/process";
import {
  compareRegistryOwners,
  ownerNameKey,
  planOwnerReplacement,
  type RegistryOwnerCheckResult,
} from "@/lib/registry-owner-check/compare";
import { hasPrivateUseChar } from "@/lib/private-use-char";
import {
  AUTO_ADD_DONE_TOKEN,
  AUTO_REMOVE_DONE_TOKEN,
  ENTRIES_DONE_TOKEN,
  isSystemExtraOnly,
  ownerDiff,
} from "@/lib/registry-owner-check/diff";
import { assignRegistryRowsToOwners, replaceRegistryEntries } from "@/lib/registry-entries/write";
import { registryOwnersToAutoAdd, uploaderMayAutoAdd } from "@/lib/registry-owner-check/auto-add";
import { pickAutoRemoveCandidates } from "@/lib/registry-owner-check/auto-remove-pick";

type Tx = ReplaceTx;

/** 1回の「比べる」で扱う上限(謄本を読むので重い)。 */
export const REGISTRY_OWNER_CHECK_RUN_MAX = 50;

/**
 * 謄本1件の文字を抜き出す時間の上限(2026-11-08 発注者依頼)。とても大きい PDF で、夜の自動の比べが
 * 2分ごとの呼び出しの持ち時間を食わないため。超えたら「読めない」で確定させず、思わぬ失敗と
 * 同じく比べ直し待ちのまま残す(前の結果も残す・夜は1時間あけて試し直す)。
 */
export const REGISTRY_OWNER_READ_TIMEOUT_MS = 20_000;

/** 謄本の名義を読む。読めなければ null。謄本が無ければ "none"。 */
async function readRegistryNames(
  propertyId: string,
): Promise<
  | {
      attachmentId: string;
      names: string[] | null;
      /** 所有者事項の行(名前・住所・持分)。登記上の記載の記録に使う。読めなければ空。全部事項は空(記録しない)。 */
      rows: { name: string; address: string | null; share: string | null }[];
      /**
       * 全部事項と比べた(2026-12-31)。自動で足す・外すはしない(下線の読み取りで決めた名義で、
       * 人の確認なしに所有者を付け外ししない=人が一覧で「謄本の名義に直す」を選ぶ)。
       */
      fullCertificate: boolean;
    }
  | "none"
> {
  const latest = await findLatestOwnerRegistryAttachment(prisma, propertyId);
  if (!latest) return "none";
  try {
    const registry = await loadLatestRegistryText(propertyId, latest.id, {
      timeoutMs: REGISTRY_OWNER_READ_TIMEOUT_MS,
    });
    // 所有者事項=表の行／全部事項=下線(抹消)を除いた今の名義人(判定できなければ null=読めない)
    const named = (registry.owners ?? []).filter((o) => o.name && o.name.trim());
    const names = named.map((o) => o.name);
    const fullCertificate = registry.certificateType === "all";
    return {
      attachmentId: latest.id,
      names: names.length > 0 ? names : null,
      rows: fullCertificate ? [] : named,
      fullCertificate,
    };
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    if (code === "REGISTRY_FILE_MISSING" || code === "REGISTRY_TEXT_UNREADABLE") {
      // ⚠読めなかったときも種別は添付の値から取る(@codex #926 P1): 全部事項の実体が無い・文字を
      //   抜き出せないときに false にすると、前の「違う・未判断」を残す守りを素通りして「読めない」で上書きする。
      return {
        attachmentId: latest.id,
        names: null,
        rows: [],
        fullCertificate: latest.registryCertificateType === "all",
      };
    }
    // 読んでいる間に別の謄本が付いた(=比べ直しの印が立つ)・消えた
    if (code === "REGISTRY_ATTACHMENT_CHANGED" || code === "REGISTRY_NOT_FOUND") return "none";
    // 時間切れ(REGISTRY_TEXT_TIMEOUT)・保存場所の故障などは投げる=呼び出し元が比べ直し待ちに残す
    throw e;
  }
}

/** 今つながっている所有者の氏名(トランザクションの中で読む)。 */
async function linkedOwnerNames(tx: Tx, propertyId: string): Promise<string[]> {
  const rows = await tx.propertyOwner.findMany({
    where: { propertyId },
    select: { owner: { select: { name: true } } },
    // 確認画面と同じ順(保存する違いの種類と、開いた中身の組をそろえる)
    orderBy: REGISTRY_OWNER_REVIEW_ORDER,
  });
  return rows.map((r) => r.owner.name);
}

/** 結果の行を押さえる(無ければ「比べ直しが要る」で作ってから)。前の値を返す。 */
async function lockCheckRow(
  tx: Tx,
  propertyId: string,
): Promise<{
  attachmentId: string | null;
  decision: string | null;
  result: string;
  stale: boolean;
  diffKind: string | null;
}> {
  await tx.$executeRaw`
    INSERT INTO registry_owner_checks (property_id, result, stale)
    VALUES (${propertyId}::uuid, 'unreadable', true)
    ON CONFLICT (property_id) DO NOTHING
  `;
  const rows = await tx.$queryRaw<
    { attachment_id: string | null; decision: string | null; result: string; stale: boolean; diff_kind: string | null }[]
  >`
    SELECT attachment_id, decision, result, stale, diff_kind FROM registry_owner_checks
    WHERE property_id = ${propertyId}::uuid
    FOR UPDATE
  `;
  const r = rows[0];
  return {
    attachmentId: r.attachment_id,
    decision: r.decision,
    result: r.result,
    stale: r.stale,
    diffKind: r.diff_kind,
  };
}

/**
 * 同じ謄本で、自動の登録をもう済ませたか(2026-11-10・@codex #688 R2)。
 * 自動で足すのは**謄本1件につき1回だけ**。足したあと・一度「同じ」になったあとに人が所有者を
 * 外しても、同じ謄本のあいだは足し直さない(外した判断を自動で戻さない)。新しい謄本で比べ直す。
 */
function autoAddAlreadyDone(
  prev: { attachmentId: string | null; result: string; diffKind: string | null },
  attachmentId: string,
): boolean {
  if (prev.attachmentId !== attachmentId) return false;
  if (prev.diffKind?.split(",").includes(AUTO_ADD_DONE_TOKEN)) return true;
  return prev.result === "same" || prev.result === "same_notation";
}

/**
 * 結果を書く(ロックの中)。「このままでよい」は、同じ謄本で・まだ違うときだけ残す
 * (新しい謄本が付いた・名義が合った=判断は要らなくなった)。
 */
async function writeResult(
  tx: Tx,
  propertyId: string,
  attachmentId: string,
  result: RegistryOwnerCheckResult,
  prev: { attachmentId: string | null; decision: string | null },
  /** 違い(mismatch)のときの種類(記号と人数だけ)。それ以外は null。 */
  diff: { kind: string; rank: number } | null,
  /** この謄本から登記上の記載の記録を試し終えたか(→ ENTRIES_DONE_TOKEN)。 */
  entriesDone = false,
): Promise<void> {
  const keepDecision =
    prev.decision === "keep" && prev.attachmentId === attachmentId && result === "mismatch";
  await tx.registryOwnerCheck.update({
    where: { propertyId },
    data: {
      attachmentId,
      result,
      stale: false,
      checkedAt: new Date(),
      diffKind:
        [diff?.kind, entriesDone ? ENTRIES_DONE_TOKEN : null].filter(Boolean).join(",") || null,
      diffRank: diff?.rank ?? null,
      ...(keepDecision ? {} : { decision: null, decidedBy: null, decidedAt: null }),
    },
  });
}

/**
 * 違い(mismatch)のときだけ、種類を求める(保存するのは記号と人数だけ)。
 * autoAddDone=謄本にだけいる人の自動の登録まで済んだ(足す人がいない・足し終えた・判断済み)。
 * 済んでいなければ印を付けない=比べ直しに回り、その回で足す。
 */
function diffOf(
  result: RegistryOwnerCheckResult,
  registryNames: readonly string[],
  systemNames: readonly string[],
  autoAddDone: boolean,
  /** 自動で外すのをこの謄本で済ませた(→ AUTO_REMOVE_DONE_TOKEN) */
  autoRemoveDone = false,
): { kind: string; rank: number } | null {
  if (result !== "mismatch") return null;
  const d = ownerDiff(registryNames, systemNames);
  const kind = [d.stored, autoAddDone ? AUTO_ADD_DONE_TOKEN : null, autoRemoveDone ? AUTO_REMOVE_DONE_TOKEN : null]
    .filter(Boolean)
    .join(",");
  return { kind, rank: d.rank };
}

/**
 * 所有者事項の行を、物件につながっている所有者(名前が同じ人)に当てて記録する。
 * 当たらない行は捨てる(まだ登録されていない人)。行が無ければ何もしない。
 *
 * ⚠名前の当て方は**名義の確認と同じそろえ方**(ownerNameKey)。比べる側が「同じ・表記の違い」と
 *   した人の行を、当てる側が別人として捨てないため。外字(私用領域の字)の名前は当てない
 *   (名義の確認でも、外字の名前はどの名前とも同じにしない)。
 * ⚠**記録は補助の情報**=失敗しても、名義の確認の結果や「直す」を巻き戻さない(内部レビュー P2)。
 *   同じトランザクションの中で SAVEPOINT を切り、失敗したら記録の分だけ取り消して続ける。
 *   ログには氏名・住所を出さない。失敗しても「試し終えた」印は付く(毎回読み直さない)=
 *   次に謄本か所有者が変わって比べ直すときに入り直る。
 */
async function recordRegistryEntriesFromCheck(
  tx: Tx,
  propertyId: string,
  rows: ReadonlyArray<{ name: string; address: string | null; share: string | null }>,
  attachmentId: string,
): Promise<void> {
  const usable = rows.filter((r) => !hasPrivateUseChar(r.name));
  if (usable.length === 0) return;
  await tx.$executeRawUnsafe("SAVEPOINT registry_entries");
  try {
    const linked = await tx.propertyOwner.findMany({
      where: { propertyId },
      orderBy: REGISTRY_OWNER_REVIEW_ORDER,
      select: { ownerId: true, owner: { select: { name: true, isArchived: true } } },
    });
    const assigned = assignRegistryRowsToOwners(
      usable,
      linked
        .filter((l) => !hasPrivateUseChar(l.owner.name))
        .map((l) => ({ ownerId: l.ownerId, name: l.owner.name, isArchived: l.owner.isArchived })),
      ownerNameKey,
    );
    await replaceRegistryEntries(tx, propertyId, assigned, attachmentId);
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT registry_entries");
  } catch (e) {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT registry_entries");
    console.error(
      `[registry-owner-check] 登記上の記載を記録できませんでした kind=${e instanceof Error ? e.name : typeof e}`,
    );
  }
}

/** 1物件で自動で足す人数の上限(取込処理が一度に受ける人数)。超える物件は人が確かめる。 */
export const REGISTRY_OWNER_AUTO_ADD_MAX = 100;

/** 名前だけで、自動で足す人がいるか(住所は足すときに読み直す)。 */
function hasOwnersToAutoAdd(registryNames: readonly string[], systemNames: readonly string[]): boolean {
  const n = registryOwnersToAutoAdd(
    registryNames.map((name) => ({ name, address: null, share: null })),
    systemNames,
  ).length;
  return n > 0 && n <= REGISTRY_OWNER_AUTO_ADD_MAX;
}

/**
 * 1物件を比べて結果を残す。謄本(所有者事項・全部事項)が無い物件は結果の行を消す。
 * 戻り値=残した結果(比べなかったら null)。
 */
export async function checkPropertyRegistryOwners(
  propertyId: string,
): Promise<RegistryOwnerCheckResult | null> {
  const read = await readRegistryNames(propertyId);
  if (read === "none") {
    // 所有者事項・全部事項の謄本が無い(消された・種類が空だけ)=比べる対象ではない
    const latest = await findLatestOwnerRegistryAttachment(prisma, propertyId);
    if (!latest) await prisma.registryOwnerCheck.deleteMany({ where: { propertyId } });
    // 謄本はあるのに読む途中で入れ替わった・見つからなかった=比べ直し待ちにして試した時刻を残す
    // (種類の無い「違う」の行が、夜の自動の比べの先頭に居座り続けないように)
    else await markRetryAfterFailure(propertyId);
    return null;
  }
  return prisma.$transaction(async (tx) => {
    await lockPropertyRow(tx, propertyId);
    const prev = await lockCheckRow(tx, propertyId);
    // ⚠読んでから今までに別の謄本が付いた/消えたら書かない(比べ直しの印のまま残す)
    const latest = await findLatestOwnerRegistryAttachment(tx, propertyId);
    if (!latest || latest.id !== read.attachmentId) return null;
    const systemNames = read.names ? await linkedOwnerNames(tx, propertyId) : [];
    const result: RegistryOwnerCheckResult = read.names
      ? compareRegistryOwners(read.names, systemNames)
      : "unreadable";
    // ⚠判定できない全部事項で、前の「違う・未判断」を消さない(2026-12-31 セキュリティ点検の指摘)。
    //   全部事項は「判定できない」(確認の要る注記・下線を読めない・30ページ超)がよくある。それを
    //   「読めない」で上書きすると、名義が違うと分かっていた物件の DM の保留(未判断の「違う」が条件)が、
    //   判定できない謄本を1通付けるだけで外れてしまう。前の「違う」を開いたまま残し、人が一覧で決める。
    //   比べた謄本は新しい全部事項に付け替える(確認画面と「このままでよい」が、いちばん新しい謄本で動くため)。
    if (
      read.fullCertificate &&
      !read.names &&
      prev.result === "mismatch" &&
      prev.decision === null &&
      prev.attachmentId !== null
    ) {
      await tx.registryOwnerCheck.update({
        where: { propertyId },
        data: {
          attachmentId: read.attachmentId,
          stale: false,
          checkedAt: new Date(),
          // 自動で足す・外す・登記上の記載の記録には回さない(印をそろえる)
          diffKind: withAllDoneTokens(prev.diffKind),
        },
      });
      return "mismatch";
    }
    // 「このままでよい」が残る(同じ謄本)物件には自動で足さない
    const kept = prev.decision === "keep" && prev.attachmentId === read.attachmentId;
    // 全部事項と比べたときは自動で足さない・外さない(印を付けて、自動の処理に回さない)
    const autoAddDone =
      read.fullCertificate ||
      kept ||
      autoAddAlreadyDone(prev, read.attachmentId) ||
      !hasOwnersToAutoAdd(read.names ?? [], systemNames);
    // 自動で外すのも謄本1件につき1回だけ(2026-11-15): 同じ謄本で一度「同じ」になった・試し終えた物件で、
    // あとから人がつないだ人は外さない(人の判断を自動で戻さない)。新しい謄本で比べ直したらまた試す。
    const autoRemoveDone =
      read.fullCertificate ||
      (prev.attachmentId === read.attachmentId &&
        (prev.result === "same" ||
          prev.result === "same_notation" ||
          !!prev.diffKind?.split(",").includes(AUTO_REMOVE_DONE_TOKEN)));
    // 登記上の記載(所有者事項の行ごとの住所と持分)を、つながっている所有者に当てて記録する
    // (2026-11-12 第2回)。添付済みの所有者事項の後追いと、足す人だけを渡す取り込み
    // (自動の登録・謄本の名義に直す)のあとの記録を、ここで受け持つ。
    // ⚠物件行を押さえたこの tx の中で。所有者(owners)の行には書かない。
    await recordRegistryEntriesFromCheck(tx, propertyId, read.rows, read.attachmentId);
    await writeResult(
      tx,
      propertyId,
      read.attachmentId,
      result,
      prev,
      diffOf(result, read.names ?? [], systemNames, autoAddDone, autoRemoveDone),
      true,
    );
    return result;
  });
}

/** 違いの種類の記号に、自動で足す・外す・登記上の記載の「済んだ」印を全部そろえる(無ければ足す)。 */
function withAllDoneTokens(stored: string | null): string {
  const parts = (stored ?? "").split(",").filter(Boolean);
  for (const t of [AUTO_ADD_DONE_TOKEN, AUTO_REMOVE_DONE_TOKEN, ENTRIES_DONE_TOKEN]) {
    if (!parts.includes(t)) parts.push(t);
  }
  return parts.join(",");
}

/** 夜の自動の比べで、失敗した(・つい1時間以内に試した)物件をもう一度試すまでの間。 */
export const REGISTRY_OWNER_CHECK_RETRY_AFTER_HOURS = 1;

/**
 * 名義の比べが外字(私用領域の字)を見分けるようになった時刻(UTC)。本番に入ったのは 2026-11-11
 * 11:07:27 JST(=02:07:27 UTC)で、少し後ろにずらして余裕を持たせた(後ろにずれた分は1回余分に比べるだけ)。
 * これより前に比べた未判断の「違う」は、種類に「外字を含む」が無いことがある=1回比べ直す。
 */
export const REGISTRY_OWNER_GAIJI_AWARE_SINCE_UTC = "2026-11-11 02:10:00";

/**
 * 「読めない」で終わった物件を、もう一度比べるまでの日数(2026-11-24)。
 * ⚠「読めない」は、謄本そのものが読めない(画像だけ等)ときのほかに、読み取りの途中の一時的な失敗
 *   (本番の入れ替えで読み取りが切れた等)でも付く。11-15 に16件がそれで「読めない」に確定し、
 *   そのあと一度も比べ直されなかった(今読むと全部読めた)。数日おきに試し直して、一時的な失敗が
 *   残り続けないようにする。本当に読めない謄本は、数日に1回読むだけ(件数はわずか)。
 */
export const REGISTRY_OWNER_UNREADABLE_RETRY_DAYS = 3;

/**
 * まだ比べていない・比べ直しが要る物件(アーカイブを除く・所有者事項か全部事項の謄本あり)。
 * 「違う」で未判断なのに違いの種類がまだ無い行(種類を残す前に比べた行)も、比べ直しに数える
 * (比べ直すと種類が埋まる・その間も一覧には出たまま)。
 * 「違う」で未判断なのに自動の登録の印(AUTO_ADD_DONE_TOKEN)が無い行も同じ(2026-11-10・
 * この仕組みより前に比べた行と、謄本にだけいる人をまだ足していない行)。
 * backoff=true(夜の自動)のときは、比べ直し待ちのうち1時間以内に試した物件を後回しにする
 * (一時的な失敗の物件を2分ごとに読み続けない)。画面のボタンは後回しにしない(今すぐ試す)。
 * 外字を見分ける前(REGISTRY_OWNER_GAIJI_AWARE_SINCE_UTC より前)に比べた未判断の「違う」で、種類に
 * 外字が無い行も同じ(2026-11-11 昼 実機確認=一覧の種類が、開いた中身の「外字を含む」と食い違って
 * いた)。比べ直すと checked_at が新しくなるので、1回だけ回る。
 * ⚠checked_at は UTC で入っている(Prisma)ので、比べる時刻も UTC にそろえる。
 */
function pendingWhereSql(limit: number | null, backoff = false) {
  const backoffHours = backoff ? REGISTRY_OWNER_CHECK_RETRY_AFTER_HOURS : 0;
  const doneTokenLike = `%${AUTO_ADD_DONE_TOKEN}%`;
  const gaijiLike = "%gaiji%";
  const gaijiSince = REGISTRY_OWNER_GAIJI_AWARE_SINCE_UTC;
  // 登記上の記載の記録を試し終えた印(ENTRIES_DONE_TOKEN)。無い行は1回比べ直して記録する。
  const entriesLike = `%${ENTRIES_DONE_TOKEN}%`;
  const unreadableRetryDays = REGISTRY_OWNER_UNREADABLE_RETRY_DAYS;
  return limit === null
    ? prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*)::bigint AS n FROM properties p
        WHERE p.is_archived = false
          AND EXISTS (SELECT 1 FROM attachments a WHERE a.property_id = p.id AND a.type = 'registry'
                      AND a.is_deleted = false AND a.registry_certificate_type IN ('owner', 'all'))
          AND NOT EXISTS (SELECT 1 FROM registry_owner_checks c WHERE c.property_id = p.id AND c.stale = false
                          AND c.diff_kind LIKE ${entriesLike}
                          AND NOT (c.result = 'mismatch' AND c.decision IS NULL
                                   AND (c.diff_kind IS NULL OR c.diff_kind NOT LIKE ${doneTokenLike}
                                        OR (c.checked_at < ${gaijiSince}::timestamp
                                            AND c.diff_kind NOT LIKE ${gaijiLike})))
                          AND NOT (c.result = 'unreadable'
                                   AND c.checked_at < (now() AT TIME ZONE 'UTC') - make_interval(days => ${unreadableRetryDays}::int)))`
    : prisma.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM properties p
        WHERE p.is_archived = false
          AND EXISTS (SELECT 1 FROM attachments a WHERE a.property_id = p.id AND a.type = 'registry'
                      AND a.is_deleted = false AND a.registry_certificate_type IN ('owner', 'all'))
          AND NOT EXISTS (SELECT 1 FROM registry_owner_checks c WHERE c.property_id = p.id AND c.stale = false
                          AND c.diff_kind LIKE ${entriesLike}
                          AND NOT (c.result = 'mismatch' AND c.decision IS NULL
                                   AND (c.diff_kind IS NULL OR c.diff_kind NOT LIKE ${doneTokenLike}
                                        OR (c.checked_at < ${gaijiSince}::timestamp
                                            AND c.diff_kind NOT LIKE ${gaijiLike})))
                          AND NOT (c.result = 'unreadable'
                                   AND c.checked_at < (now() AT TIME ZONE 'UTC') - make_interval(days => ${unreadableRetryDays}::int)))
          AND NOT EXISTS (SELECT 1 FROM registry_owner_checks c WHERE c.property_id = p.id AND c.stale = true
                          AND ${backoffHours}::int > 0
                          AND c.checked_at > (now() AT TIME ZONE 'UTC') - make_interval(hours => ${backoffHours}::int))
        ORDER BY p.id
        LIMIT ${limit}`;
}

export async function countPendingRegistryOwnerChecks(): Promise<number> {
  const rows = (await pendingWhereSql(null)) as { n: bigint }[];
  return Number(rows[0]?.n ?? 0);
}

/**
 * 比べられなかった(思わぬ失敗=保存場所の一時的な故障・ロック待ちの打ち切りなど)物件に、
 * 「試した時刻」だけを残す。**比べ直し待ちのまま**にして、あとでもう一度試す(@codex #679 R1 P2)。
 * ⚠「読めない」で確定させると、一時的な故障でも二度と比べられず、名義の警告が出なくなる。
 * ⚠前に比べた結果(違う など)と判断はそのまま残す(故障の間に警告が消えないように)。
 * 夜の自動の比べは、試した時刻から1時間は後回しにする(同じ物件を2分ごとに読み続けない)。
 */
async function markRetryAfterFailure(propertyId: string): Promise<void> {
  try {
    await prisma.$executeRaw`
      INSERT INTO registry_owner_checks (property_id, result, stale, checked_at)
      VALUES (${propertyId}::uuid, 'unreadable', true, (now() AT TIME ZONE 'UTC'))
      ON CONFLICT (property_id) DO UPDATE
        SET stale = true, checked_at = (now() AT TIME ZONE 'UTC')
    `;
  } catch {
    // 物件が消えた等。次の回で対象から外れる
  }
}

/**
 * まだ比べていない物件を最大 limit 件比べる。結果ごとの件数を返す(名前・物件は返さない)。
 * deadline を渡すと、その時刻を過ぎたら次の物件を始めない(夜の自動の比べで、2分ごとの
 * 呼び出しの持ち時間を越えないため)。
 */
export async function runRegistryOwnerChecks(
  limit: number,
  /** backoff=夜の自動(失敗して1時間以内の物件を後回し) */
  opts: { deadline?: number; backoff?: boolean } = {},
): Promise<{
  processed: number;
  counts: Record<string, number>;
  failed: number;
  remaining: number;
}> {
  const n = Math.max(1, Math.min(Math.floor(limit), REGISTRY_OWNER_CHECK_RUN_MAX));
  const targets = (await pendingWhereSql(n, opts.backoff ?? false)) as { id: string }[];
  const counts: Record<string, number> = {};
  let failed = 0;
  let processed = 0;
  for (const { id } of targets) {
    if (opts.deadline !== undefined && Date.now() >= opts.deadline) break;
    processed += 1;
    try {
      const r = await checkPropertyRegistryOwners(id);
      const k = r ?? "skipped";
      counts[k] = (counts[k] ?? 0) + 1;
      // 違う → 謄本にだけいる人を自動で登録(2026-11-10 発注者決定)
      if (r === "mismatch") {
        const added = await autoAddRegistryOnlyOwners(id);
        if (added > 0) {
          counts.auto_added = (counts.auto_added ?? 0) + 1;
          counts.auto_added_people = (counts.auto_added_people ?? 0) + added;
        }
        // 謄本の人が全員いてシステムにだけ余分な人がいる → 余分な人を自動で外す(2026-11-15 発注者)
        const removed = await autoRemoveSystemOnlyOwners(id);
        if (removed > 0) {
          counts.auto_removed = (counts.auto_removed ?? 0) + 1;
          counts.auto_removed_people = (counts.auto_removed_people ?? 0) + removed;
        }
      }
    } catch (e) {
      failed += 1;
      // ⚠生のエラー文は出さない(謄本由来の文字を含みうる)
      const kind = e instanceof Error ? e.name : typeof e;
      console.error(`[registry-owner-check] 比べられませんでした kind=${kind}`);
      await markRetryAfterFailure(id);
    }
  }
  // 前に比べ終えて判断待ちの物件(反映前に比べたもの)も、時間が残っていれば少しずつ試す
  if (opts.deadline === undefined || Date.now() < opts.deadline) {
    const r = await autoRemovePendingCandidates(AUTO_REMOVE_PENDING_PER_RUN, opts.deadline);
    if (r.properties > 0) {
      counts.auto_removed = (counts.auto_removed ?? 0) + r.properties;
      counts.auto_removed_people = (counts.auto_removed_people ?? 0) + r.people;
    }
    failed += r.failed;
  }
  return { processed, counts, failed, remaining: await countPendingRegistryOwnerChecks() };
}

/**
 * 夜の自動の比べ(2026-11-08 発注者決定)。**新しい timer は置かず**、通知の送信で2分ごとに
 * 呼ばれている `/api/notifications/push-run` の最後に相乗りする。
 * - 日本時間の 2:00〜5:00 だけ動く(昼の画面を遅くしない)
 * - 1回(2分ごと)に最大 perTick 件・持ち時間 tickBudgetMs まで
 * - 1晩(その夜の 2:00 以降)に比べた件数が perNight に達したら、その夜はもう動かない
 *   (数え方は結果の行の checked_at=手で比べた分も含む)
 * 対象は画面のボタンと同じ「まだ比べていない・比べ直し待ち」。
 */
export const NIGHTLY_REGISTRY_OWNER_CHECK = {
  startHourJst: 2,
  endHourJst: 5,
  perTick: 20,
  perNight: 2000,
  tickBudgetMs: 30_000,
} as const;

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** その時刻が夜の枠の中なら、その夜の始まり(日本時間 2:00)を返す。枠の外なら null。 */
export function nightlyWindowStart(now: Date): Date | null {
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  const hour = jst.getUTCHours();
  if (hour < NIGHTLY_REGISTRY_OWNER_CHECK.startHourJst || hour >= NIGHTLY_REGISTRY_OWNER_CHECK.endHourJst) {
    return null;
  }
  const startJst = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate(), NIGHTLY_REGISTRY_OWNER_CHECK.startHourJst);
  return new Date(startJst - JST_OFFSET_MS);
}

export async function runNightlyRegistryOwnerChecks(
  now: Date,
  /** perTick / perNight はテストで小さくするためだけの差し替え口(既定=上の定数) */
  opts: { deadline?: number; perTick?: number; perNight?: number } = {},
): Promise<
  | { skipped: "outside_window" | "nightly_cap" | "no_time" }
  | { processed: number; counts: Record<string, number>; failed: number; remaining: number; doneTonight: number }
> {
  const windowStart = nightlyWindowStart(now);
  if (!windowStart) return { skipped: "outside_window" };
  const doneTonight = await prisma.registryOwnerCheck.count({ where: { checkedAt: { gte: windowStart } } });
  const quota = (opts.perNight ?? NIGHTLY_REGISTRY_OWNER_CHECK.perNight) - doneTonight;
  if (quota <= 0) return { skipped: "nightly_cap" };
  const deadline = Math.min(Date.now() + NIGHTLY_REGISTRY_OWNER_CHECK.tickBudgetMs, opts.deadline ?? Infinity);
  if (Date.now() >= deadline) return { skipped: "no_time" };
  const r = await runRegistryOwnerChecks(Math.min(opts.perTick ?? NIGHTLY_REGISTRY_OWNER_CHECK.perTick, quota), {
    deadline,
    backoff: true,
  });
  return { ...r, doneTonight: doneTonight + r.processed };
}

/**
 * DM が「未判断」(hold)なら「送付可」(send)に戻す(ロックの中)。書いた値を返す(未判断でなければ null)。
 * ⚠業者の名簿と同じ名前の所有者がいれば、送付可にせず「送付不可」にする("no_send" を返す・2026-11-16 発注者)。
 */
export async function restoreDmSendIfHold(
  tx: Tx,
  propertyId: string,
  userId: string,
): Promise<"send" | "no_send" | null> {
  // ⚠1物件だけ聞いたので「見つかったか」で決める(返る id は小文字=URL の大文字の id と比べない・@codex #747 P2)
  const agentName =
    (await findPropertiesWithAgentNameOwners(tx as unknown as AgentNameExclusionTx, [propertyId])).size > 0;
  const to = agentName ? "no_send" : "send";
  const updated = await tx.property.updateMany({
    where: { id: propertyId, dmStatus: "hold" },
    // ⚠版を上げる(開いている編集画面の古い値で黙って戻されないように=一括更新と同じ)
    data: { dmStatus: to, version: { increment: 1 } },
  });
  if (updated.count === 0) return null;
  await tx.changeLog.create({
    data: {
      targetTable: "properties",
      targetId: propertyId,
      fieldName: "dmStatus",
      oldValue: "hold",
      newValue: to,
      source: "manual",
      changedBy: userId,
    },
  });
  return to;
}

/**
 * 名義の確認で人が DM を選んだ(送付可に戻す/戻さない)ので、DM判断の所有者待ちの印を下ろす
 * (2026-11-14・@codex #728)。戻さなかった=未判断のままにすると決めた、なので自動の仕分けで送付可にしない。
 * DM判断の値は変えない(編集画面が送らない項目だけなので版も上げない)。
 */
export async function settleDmOwnerPending(tx: Tx, propertyId: string): Promise<void> {
  await tx.property.updateMany({ where: { id: propertyId }, data: { dmOwnerPending: false } });
}

/** 置き換え(謄本の名義に直す)のあと、同じトランザクションで比べ直して結果を残す。 */
export async function recordCheckAfterReplace(
  tx: Tx,
  propertyId: string,
  attachmentId: string,
  registryNames: string[],
  /**
   * 所有者事項の行(名前・住所・持分)。渡されたら、同じトランザクションで登記上の記載も記録する
   * (2026-11-12 第2回)。足す取り込みは足す人だけを渡すので行を記録しない(partialOwners)=
   * 書類の行を全部持っているここで記録し、もう一度読み直すむだを出さない。
   */
  registryRows?: ReadonlyArray<{ name: string; address: string | null; share: string | null }>,
): Promise<RegistryOwnerCheckResult> {
  const prev = await lockCheckRow(tx, propertyId);
  const systemNames = await linkedOwnerNames(tx, propertyId);
  const result = compareRegistryOwners(registryNames, systemNames);
  if (registryRows) {
    await recordRegistryEntriesFromCheck(
      tx,
      propertyId,
      registryRows.filter((o) => o.name && o.name.trim()),
      attachmentId,
    );
  }
  // 直したあと(謄本の人は全員そろった)=自動で足す人はもういない
  await writeResult(
    tx,
    propertyId,
    attachmentId,
    result,
    prev,
    diffOf(result, registryNames, systemNames, true),
    registryRows !== undefined,
  );
  return result;
}

/** 自動の登録の履歴・取込記録に残す名前(生のファイル名は使わない)。 */
export const REGISTRY_OWNER_AUTO_ADD_AUDIT_LABEL = "謄本にだけいる人を自動で登録";

/**
 * 自動の登録を誰の操作として残すか(2026-11-10)=**その謄本を添付した人**。
 * その人が今も有効で、自分で謄本から所有者を反映できる権限(uploaderMayAutoAdd)と、その物件の
 * 担当範囲を持つときだけ返す。持たなければ null=自動では足さず、人が一覧で確かめる。
 * ⚠管理者など別の人の名前を借りない(所有者を書けない人が偽の謄本を添付して、管理者の名前で
 *   所有者を足させる抜け道になる=自動のセキュリティ点検の指摘)。
 */
async function autoAddActor(
  propertyId: string,
  attachmentId: string,
  owners: ReadonlyArray<{ name: string; address: string | null }>,
): Promise<{ id: string; role: string } | null> {
  const a = await prisma.attachment.findUnique({ where: { id: attachmentId }, select: { uploadedBy: true } });
  const u = a
    ? await prisma.user.findUnique({ where: { id: a.uploadedBy }, select: { id: true, role: true, isActive: true } })
    : null;
  if (!u || !u.isActive) return null;
  const property = await prisma.property.findUnique({
    where: { id: propertyId },
    select: { id: true, assignedTo: true, createdBy: true },
  });
  if (!property || !canAccessPropertyRecord({ id: u.id, role: u.role }, property)) return null;
  if (!uploaderMayAutoAdd(await getUserPermissions(u.id), owners)) return null;
  return { id: u.id, role: u.role };
}

/**
 * 自動では足さないと決まった(添付した人に権限が無い等)=印だけ付けて、比べ直しに回さない。
 * 1文の書き込み(結果の行だけ)。比べたあとに謄本・所有者が変わっていたら付けない。
 */
async function markAutoAddDone(propertyId: string, attachmentId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE registry_owner_checks
       SET diff_kind = diff_kind || ${`,${AUTO_ADD_DONE_TOKEN}`}
     WHERE property_id = ${propertyId}::uuid AND attachment_id = ${attachmentId}::uuid
       AND stale = false AND result = 'mismatch' AND decision IS NULL
       AND diff_kind IS NOT NULL AND diff_kind NOT LIKE ${`%${AUTO_ADD_DONE_TOKEN}%`}
  `;
}

const nameKeys = (owners: ReadonlyArray<{ name: string }>) =>
  owners.map((o) => ownerNameKey(o.name)).sort().join("\n");

/**
 * 「違う」と比べた物件で、謄本にだけいる人をシステムの所有者に足す(2026-11-10 発注者決定)。
 * 足した人数を返す(足さなければ 0)。誰を足すかは auto-add.ts。
 * - システムにだけいる人は外さない。今いる人の名前・住所は変えない(足すだけ)
 * - 表記だけの違い(漢字1字ずつ・法人の書き方)の人は足さない
 * - 「このままでよい」を選んだ物件・比べ直し待ちの物件には何もしない
 * - DM の保留はそのまま
 * ⚠足す処理は「謄本の名義に直す」の足す側と同じ(processRegistryPdf)。1つのトランザクションで、
 *   ロックの中で比べた結果と足す人を見直し、比べ直した結果(印つき)も同じトランザクションで残す。
 * ⚠氏名・住所はログに出さない(呼び出し元も人数だけ)。
 */
export async function autoAddRegistryOnlyOwners(propertyId: string): Promise<number> {
  const row = await prisma.registryOwnerCheck.findUnique({
    where: { propertyId },
    select: { attachmentId: true, result: true, decision: true, stale: true, diffKind: true },
  });
  if (!row || row.stale || row.result !== "mismatch" || row.decision !== null || !row.attachmentId) return 0;
  if (row.diffKind?.split(",").includes(AUTO_ADD_DONE_TOKEN)) return 0;
  const registry = await loadLatestRegistryText(propertyId, row.attachmentId, {
    timeoutMs: REGISTRY_OWNER_READ_TIMEOUT_MS,
  });
  // ⚠全部事項と比べた物件は自動で足さない(比べたときに印を付けているが、ここでも止める)
  if (registry.certificateType === "all") {
    await markAutoAddDone(propertyId, registry.attachmentId);
    return 0;
  }
  const registryOwners = registry.owners ?? [];
  const registryNames = registryOwners.map((o) => o.name).filter((n) => n && n.trim());
  const targets = registryOwnersToAutoAdd(
    registryOwners,
    await linkedOwnerNames(prisma as unknown as Tx, propertyId),
  );
  if (targets.length === 0 || targets.length > REGISTRY_OWNER_AUTO_ADD_MAX) return 0;
  const actor = await autoAddActor(propertyId, registry.attachmentId, targets);
  if (!actor) {
    // 添付した人が自分では反映できない=自動では足さない(人が一覧で確かめる)。比べ直しには回さない
    await markAutoAddDone(propertyId, registry.attachmentId);
    return 0;
  }

  await processRegistryPdf({
    session: actor,
    text: registry.text,
    propertyId,
    // ⚠生ファイル名ではなく固定ラベル(ImportJob と AuditLog に残るため)
    fileName: REGISTRY_OWNER_AUTO_ADD_AUDIT_LABEL,
    // ⚠足すのは謄本にだけいる人だけ
    edited: { owners: targets.map((o) => ({ name: o.name, address: o.address, share: o.share })) },
    // ⚠足す人は同じ名前の行を1つにまとめた後=書類の行の全部ではない。登記上の記載は記録しない。
    partialOwners: true,
    // ⚠必ず null(添付は既にある)
    pdfBuffer: null,
    ...processArgsForRegistry(registry, "edited_owners"),
    enforcePropertyScope: true,
    ownersOnly: true,
    sanitizeFailureDetails: true,
    beforeFirstWrite: async (tx) => {
      // 順序は 物件 → 添付(反映・直すと同じ)。読んだ謄本が今も最新か。
      await tx.$queryRaw`
        SELECT id FROM attachments
        WHERE property_id = ${propertyId}::uuid AND type = 'registry'
        FOR UPDATE
      `;
      const latest = await findLatestOwnerRegistryAttachment(tx, propertyId);
      if (!latest || latest.id !== registry.attachmentId) throw attachmentChangedError();
    },
    // 外す人はいない。ロックの中で、比べた結果と足す人が今も同じかを見直すだけ
    replaceExistingOwners: async (tx) => {
      const prev = await lockCheckRow(tx, propertyId);
      if (
        prev.stale ||
        prev.result !== "mismatch" ||
        prev.decision !== null ||
        prev.attachmentId !== registry.attachmentId
      ) {
        throw checkChangedError();
      }
      const fresh = registryOwnersToAutoAdd(registryOwners, await linkedOwnerNames(tx, propertyId));
      if (nameKeys(fresh) !== nameKeys(targets)) throw ownersChangedError();
    },
    beforeCommit: async (tx) => {
      await recordCheckAfterReplace(tx, propertyId, registry.attachmentId, registryNames, registryEntryRowsOf(registry));
    },
  });
  return targets.length;
}

/** 自動で外したときの取込記録・監査の名前(生のファイル名は使わない)。 */
export const REGISTRY_OWNER_AUTO_REMOVE_AUDIT_LABEL = "謄本にいない人を自動で外す";

/** 1回の「比べる」(夜の自動・画面のボタン)のついでに試す、前に比べ終えた物件の上限。 */
export const AUTO_REMOVE_PENDING_PER_RUN = 10;

/**
 * 判断待ちから候補を読む上限(当たらない行を除く前の行数)。判断待ちの「違う」は今150件ほどで、
 * 当たらない行で埋まって先へ進めなくならない大きさにする(@codex #734 P2)。
 */
export const AUTO_REMOVE_SCAN_MAX = 5000;

/** 自動で外すのを試し終えた(外さないと決まった)印。比べたあとに謄本・所有者が変わっていたら付けない。 */
async function markAutoRemoveDone(propertyId: string, attachmentId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE registry_owner_checks
       SET diff_kind = diff_kind || ${`,${AUTO_REMOVE_DONE_TOKEN}`}
     WHERE property_id = ${propertyId}::uuid AND attachment_id = ${attachmentId}::uuid
       AND stale = false AND result = 'mismatch' AND decision IS NULL
       AND diff_kind IS NOT NULL AND diff_kind NOT LIKE ${`%${AUTO_REMOVE_DONE_TOKEN}%`}
  `;
}

/**
 * 「違う」と比べた物件で、謄本の人が全員システムにいて、システムにだけ余分な人がいるとき、
 * 余分な人を物件から自動で外す(2026-11-15 発注者「外してよい」=11-10 の「外さない」を変更)。
 * 外した人数を返す(外さなければ 0)。
 * - 外し方は「謄本の名義に直す」と同じ(replaceRegistryOwnersOnProperty)。所有者の情報そのものは消さず、
 *   つながりだけを外して変更履歴(「自動」)に残す。外す人に物件のメモがあれば外さない(人が判断)。
 * - 誰の操作として残すかは自動の登録と同じ=その謄本を添付した人(権限と担当範囲があるときだけ)。
 * - 外せないと決まったら印を付け、同じ謄本のあいだはもう試さない。
 * - 外したら同じトランザクションで比べ直す(「同じ」になれば DM判断の自動仕分けに回る)。
 * ⚠氏名・住所はログに出さない。
 */
export async function autoRemoveSystemOnlyOwners(propertyId: string): Promise<number> {
  const row = await prisma.registryOwnerCheck.findUnique({
    where: { propertyId },
    select: { attachmentId: true, result: true, decision: true, stale: true, diffKind: true },
  });
  if (!row || row.stale || row.result !== "mismatch" || row.decision !== null || !row.attachmentId) return 0;
  if (!isSystemExtraOnly(row.diffKind)) return 0;
  const registry = await loadLatestRegistryText(propertyId, row.attachmentId, {
    timeoutMs: REGISTRY_OWNER_READ_TIMEOUT_MS,
  });
  // ⚠全部事項と比べた物件は自動で外さない(人が一覧で判断する)
  if (registry.certificateType === "all") {
    await markAutoRemoveDone(propertyId, registry.attachmentId);
    return 0;
  }
  const registryOwners = registry.owners ?? [];
  const linked = await prisma.propertyOwner.findMany({
    where: { propertyId },
    select: { ownerId: true, owner: { select: { name: true } } },
    orderBy: REGISTRY_OWNER_REVIEW_ORDER,
  });
  const plan = planOwnerReplacement(
    registryOwners,
    linked.map((l) => ({ ownerId: l.ownerId, name: l.owner.name })),
  );
  // 外すだけで済む形(足す人がいない・外す人がいる)のときだけ。違えば人が判断する
  if (registryOwners.length === 0 || plan.add.length > 0 || plan.removeOwnerIds.length === 0) {
    await markAutoRemoveDone(propertyId, registry.attachmentId);
    return 0;
  }
  const actor = await autoAddActor(propertyId, registry.attachmentId, []);
  if (!actor) {
    await markAutoRemoveDone(propertyId, registry.attachmentId);
    return 0;
  }
  try {
    await replaceRegistryOwnersOnProperty({
      session: actor,
      perms: await getUserPermissions(actor.id),
      propertyId,
      expectedAttachmentId: registry.attachmentId,
      expectedLinkedOwnerIds: linked.map((l) => l.ownerId),
      expectedRemoveOwnerIds: plan.removeOwnerIds,
      auditLabel: REGISTRY_OWNER_AUTO_REMOVE_AUDIT_LABEL,
      changeSource: "auto",
      // 外す前に、比べた結果の行をロックして「比べたあと誰も所有者・謄本を変えていない」かを見る。
      // 謄本を読んでいる間に人が所有者をつないだら(トリガーが stale を立てる)外さない=比べ直しに回す
      beforeChange: async (tx) => {
        const prev = await lockCheckRow(tx, propertyId);
        if (
          prev.stale ||
          prev.result !== "mismatch" ||
          prev.decision !== null ||
          prev.attachmentId !== registry.attachmentId
        ) {
          throw checkChangedError();
        }
      },
      beforeCommit: async (tx, registryNames, registryRows) => {
        // ロックの中で、比べた結果が今も「未判断の違う・同じ謄本」かを見直してから比べ直す。
        // ⚠stale は見ない: この同じトランザクションで外したつながりに、トリガーが比べ直しの印を立てる
        //   (所有者のほかの変更は、置き換えの中で「つながっている人が見せたときと同じか」を見ている)
        const prev = await lockCheckRow(tx, propertyId);
        if (prev.result !== "mismatch" || prev.decision !== null || prev.attachmentId !== registry.attachmentId) {
          throw checkChangedError();
        }
        await recordCheckAfterReplace(tx, propertyId, registry.attachmentId, registryNames, registryRows);
      },
    });
  } catch (e) {
    // 外す人にメモがある・途中で所有者や謄本が変わった等=自動では外さない(人が一覧で判断)
    if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
      await markAutoRemoveDone(propertyId, registry.attachmentId);
      return 0;
    }
    throw e;
  }
  return plan.removeOwnerIds.length;
}

/**
 * 前に比べ終えて判断待ちの「違う」のうち、自動で外す形の物件を少しずつ試す(反映前に比べた物件のため)。
 * 外した物件の数・外した人数・失敗の数を返す。
 */
export async function autoRemovePendingCandidates(
  limit: number,
  deadline?: number,
): Promise<{ properties: number; people: number; failed: number }> {
  const rows = await prisma.$queryRaw<{ property_id: string; diff_kind: string | null }[]>`
    SELECT c.property_id, c.diff_kind FROM registry_owner_checks c
    JOIN properties p ON p.id = c.property_id
    WHERE c.result = 'mismatch' AND c.decision IS NULL AND c.stale = false AND p.is_archived = false
      AND c.diff_kind LIKE '%count:%' AND c.diff_kind NOT LIKE ${`%${AUTO_REMOVE_DONE_TOKEN}%`}
    ORDER BY c.checked_at ASC
    LIMIT ${AUTO_REMOVE_SCAN_MAX}
  `;
  const out = { properties: 0, people: 0, failed: 0 };
  for (const propertyId of pickAutoRemoveCandidates(rows, limit)) {
    if (deadline !== undefined && Date.now() >= deadline) break;
    try {
      const n = await autoRemoveSystemOnlyOwners(propertyId);
      if (n > 0) {
        out.properties += 1;
        out.people += n;
      }
    } catch (e) {
      out.failed += 1;
      const kind = e instanceof Error ? e.name : typeof e;
      console.error(`[registry-owner-check] 自動で外せませんでした kind=${kind}`);
    }
  }
  return out;
}

export const checkChangedError = () =>
  new ApiError(
    409,
    "この物件はあとから所有者か謄本が変わりました。開き直してください",
    "REGISTRY_OWNER_CHECK_CHANGED",
  );

/** 「このままでよい」。判断した人と日時を残す。restoreDm なら DM を送付可に戻す。 */
export async function keepRegistryOwners(args: {
  session: { id: string; role: string };
  propertyId: string;
  expectedAttachmentId: string;
  restoreDm: boolean;
}): Promise<{ dmRestored: boolean; dmAgentNoSend: boolean }> {
  const { session, propertyId } = args;
  return prisma.$transaction(async (tx) => {
    await lockPropertyRecordForWrite(tx, propertyId, session);
    const rows = await tx.$queryRaw<
      { attachment_id: string | null; decision: string | null; result: string; stale: boolean }[]
    >`
      SELECT attachment_id, decision, result, stale FROM registry_owner_checks
      WHERE property_id = ${propertyId}::uuid
      FOR UPDATE
    `;
    const row = rows[0];
    if (
      !row ||
      row.stale ||
      row.result !== "mismatch" ||
      row.decision !== null ||
      row.attachment_id !== args.expectedAttachmentId
    ) {
      throw checkChangedError();
    }
    await tx.registryOwnerCheck.update({
      where: { propertyId },
      data: { decision: "keep", decidedBy: session.id, decidedAt: new Date() },
    });
    const dm = args.restoreDm ? await restoreDmSendIfHold(tx, propertyId, session.id) : null;
    await settleDmOwnerPending(tx, propertyId);
    // dmAgentNoSend=戻すを選んだが、業者の名簿と同じ名前の所有者がいたので送付不可にした(2026-11-16)
    return { dmRestored: dm === "send", dmAgentNoSend: dm === "no_send" };
  });
}
