/**
 * 謄本の名義の確認(本物の Postgres・2026-11-08)
 *
 * 確かめること: 比べ直しの印を立てるトリガー/比べた結果/「このままでよい」と DM を戻す/
 * 「謄本の名義に直す」(外す・足すが1つのトランザクション・失敗で何も変わらない・元に戻せる履歴)。
 * ⚠`PUSH_DB_TEST_URL`(全 migration を流した使い捨ての DB)があるときだけ動く。中身は消す。
 *   手元: 空の DB に `DATABASE_URL=<DB> npx prisma migrate deploy` →
 *   `PUSH_DB_TEST_URL=<DB> npx vitest run --no-file-parallelism <このファイル>`
 * ⚠謄本の中身は架空(並びだけ実物の所有者事項の表を写した)。PDF の読み取りは作り物
 *   (保存場所の「中身」=テキストを返す)にして、表の読み取り以降は本物を通す。
 */
import { describe, it, expect, vi } from "vitest";

vi.hoisted(() => {
  const url = process.env.PUSH_DB_TEST_URL;
  if (url) {
    process.env.DATABASE_URL = url;
    process.env.NEXT_PUBLIC_USE_MOCK = "true"; // 監査ログは書かない(writeAuditLog が飛ばす)
    process.env.NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET || "db-test-secret";
  }
});

vi.mock("@/lib/api-helpers", () => {
  class ApiError extends Error {
    status: number;
    code: string;
    constructor(status: number, message: string, code = "ERROR") {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  // 謄本を添付した人の権限(自動の登録で見る)。NO_PERMS に入れた人だけ何も持たない
  const getUserPermissions = async (id: string) =>
    (globalThis as { __NO_PERMS__?: Set<string> }).__NO_PERMS__?.has(id)
      ? []
      : [
          ...[["property", "read"], ["registry_pdf", "preview"], ["import", "write"], ["owner", "write"]].map(
            ([resource, action]) => ({ resource, action, granted: true }),
          ),
          ...["owner_name", "owner_address"].map((resource) => ({ resource, action: "full", granted: true })),
        ];
  return { ApiError, getUserPermissions };
});
const NO_PERMS = new Set<string>();
(globalThis as { __NO_PERMS__?: Set<string> }).__NO_PERMS__ = NO_PERMS;

// 保存場所: fileUrl をそのままキーにして、登録したテキストを中身として返す
const TEXTS = new Map<string, string>();
// 読むときに一度だけ走らせる処理(読んでいる最中に別の人が所有者をつなぐ、の作り物・@codex #734 R2)
const READ_HOOKS = new Map<string, () => Promise<void>>();
(globalThis as { __READ_HOOKS__?: Map<string, () => Promise<void>> }).__READ_HOOKS__ = READ_HOOKS;
vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return {
    ...actual,
    getStorage: () => ({
      keyFromUrl: (u: string) => u,
      read: async (key: string) => {
        // 思わぬ失敗(保存場所の故障など)の作り物
        if (key.includes("/broken/")) throw new Error("storage down");
        const hooks = (globalThis as { __READ_HOOKS__?: Map<string, () => Promise<void>> }).__READ_HOOKS__;
        const hook = hooks?.get(key);
        if (hook) {
          hooks!.delete(key);
          await hook();
        }
        return TEXTS.has(key) ? { body: Buffer.from(key) } : null;
      },
    }),
  };
});
// 中身が HANG の謄本は「上限を渡されたら時間切れ」の作り物(本物の打ち切りは pdf-extract-timeout.test)
const HANG = "__HANG__";
const READ_TIMEOUTS: Array<number | undefined> = [];
vi.mock("@/lib/pdf-extract", () => ({
  extractTextFromPdf: async (buf: Buffer, opts: { timeoutMs?: number } = {}) => {
    READ_TIMEOUTS.push(opts.timeoutMs);
    const text = TEXTS.get(buf.toString()) ?? "";
    if (text === HANG && opts.timeoutMs !== undefined) {
      throw Object.assign(new Error("PDF read timed out"), { code: "PDF_READ_TIMEOUT" });
    }
    return text;
  },
}));

// 全部事項(2026-12-31): 図形の下線を読む所だけ作り物にする。保存場所の「中身」(キー)に登録した
// 【…】つきの文章(【】=下線)を、本物の判定(analyzeRegistryRights)に通す。PDF を渡さない呼び出し
// (取込処理が本文だけで判定する経路)は本物のまま=そこを通ると下線を見分けられない。
const MARKED = new Map<string, string>();
(globalThis as { __MARKED__?: Map<string, string> }).__MARKED__ = MARKED;
const PAGE_LIMIT = "__PAGE_LIMIT__";
vi.mock("@/lib/registry-strike", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/registry-strike")>();
  const { analyzeRegistryRights } = await import("@/lib/registry-strike/analyze");
  const { marked } = await import("@/lib/registry-strike/__tests__/helpers");
  return {
    ...actual,
    summarizeRegistryRightsWithReason: async (input: { pdf?: Buffer | null; text: string }) => {
      if (!input.pdf) return actual.summarizeRegistryRightsWithReason(input);
      const src = (globalThis as { __MARKED__?: Map<string, string> }).__MARKED__?.get(input.pdf.toString());
      if (src === "__PAGE_LIMIT__") return { rights: null, notJudged: "page_limit" as const };
      if (!src) return { rights: null, notJudged: "failed" as const };
      return { rights: analyzeRegistryRights(marked(src), { underlineChecked: true }), notJudged: null };
    },
  };
});

import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import {
  autoRemovePendingCandidates,
  autoRemoveSystemOnlyOwners,
  checkPropertyRegistryOwners,
  keepRegistryOwners,
  recordCheckAfterReplace,
  restoreDmSendIfHold,
  runNightlyRegistryOwnerChecks,
  runRegistryOwnerChecks,
  NIGHTLY_REGISTRY_OWNER_CHECK,
  REGISTRY_OWNER_READ_TIMEOUT_MS,
  REGISTRY_OWNER_UNREADABLE_RETRY_DAYS,
} from "@/lib/registry-owner-check/service";
import { QUALITY_RULES, qualityWarningWhere } from "@/lib/quality-check-rules";
import { applyRegistryOwnersToProperty, replaceRegistryOwnersOnProperty } from "@/lib/registry-owner-apply/apply";
import { kouWith } from "@/lib/registry-strike/__tests__/helpers";
const failures: string[] = [];
function check(name: string, cond: boolean, extra?: unknown) {
  if (!cond) failures.push(`${name}${extra !== undefined ? " " + JSON.stringify(extra) : ""}`);
}

const ADDR = "東京都千代田区丸の内一丁目1番1号";
/** 所有者事項の表(2列)の並びを写した架空のテキスト */
function registryText(owners: Array<{ name: string; address?: string }>): string {
  const rows: string[] = [];
  owners.forEach((o, i) => {
    if (i > 0) rows.push("┠────────────────────┼─────────────┨");
    rows.push(`┃${o.address ?? ADDR} │${o.name} ┃`);
  });
  return [
    "2026/09/15 10:00 登記情報提供サービス。",
    "東京都千代田区丸の内一丁目1-1 所有者事項 （土地）",
    "┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓",
    "┃ 所 有 者 ┃",
    "┠────────────────────┬─────────────┨",
    "┃ 住 所 │ 氏 名 ┃",
    "┠────────────────────┼─────────────┨",
    ...rows,
    "┗━━━━━━━━━━━━━━━━━━┷━━━━━━━━━┛",
    "",
    "-- 1 of 1 --",
  ].join("\n");
}

const PERMS = [
  ...["owner_name", "owner_address"].map((resource) => ({ resource, action: "full", granted: true })),
];

async function reset() {
  TEXTS.clear();
  MARKED.clear();
  await prisma.$executeRawUnsafe(
    `TRUNCATE registry_owner_checks, change_logs, comments, property_owners, owners, attachments, import_job_rows, import_jobs, properties, users CASCADE`,
  );
}
async function user() {
  const id = randomUUID();
  await prisma.$executeRawUnsafe(
    `INSERT INTO users (id, email, name, password_hash, updated_at, role, is_active) VALUES ($1::uuid, $2, 'x', 'x', now(), 'admin'::"Role", true)`,
    id, `${id}@x.test`,
  );
  return id;
}
async function property(createdBy: string, dm = "hold") {
  const id = randomUUID();
  await prisma.$executeRawUnsafe(
    `INSERT INTO properties (id, property_type, address, registry_status, dm_status, created_by, updated_at) VALUES ($1::uuid, 'land', 'x', 'obtained', $3::"DmStatus", $2::uuid, now())`,
    id, createdBy, dm,
  );
  return id;
}
async function owner(name: string, address: string | null = ADDR) {
  const o = await prisma.owner.create({ data: { name, address }, select: { id: true } });
  return o.id;
}
async function link(propertyId: string, ownerId: string, extra: { note?: string; isPrimary?: boolean; relationship?: string } = {}) {
  await prisma.propertyOwner.create({ data: { propertyId, ownerId, ...extra } });
}
async function registry(propertyId: string, uploadedBy: string, owners: Array<{ name: string; address?: string }> | string) {
  const url = `/uploads/test/${randomUUID()}.pdf`;
  TEXTS.set(url, typeof owners === "string" ? owners : registryText(owners));
  const a = await prisma.attachment.create({
    data: {
      targetType: "property", targetId: propertyId, propertyId, type: "registry", registryCertificateType: "owner",
      fileName: "x.pdf", fileUrl: url, fileSize: 1, mimeType: "application/pdf", uploadedBy,
    },
    select: { id: true },
  });
  return a.id;
}
/**
 * 全部事項の甲区(架空)。【】=下線。1番 甲野一郎 → 2番(抹消された登記・架空不動産株式会社) →
 * 4番 乙川二郎(古い氏名に下線) → 付記で 丙山二郎。**今の名義人は 丙山二郎 だけ**。
 */
const FULL_DOC = kouWith(`
┃１ │所有権移転 │平成３年８月２日 │原因 平成３年４月１１日相続 ┃
┃ │ │第１１１１１号 │所有者 杉並区架空一丁目１番１号 ┃
┃ │ │ │ 甲 野 一 郎 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃【２】 │【所有権移転】 │【令和１年９月２５日】 │【原因】 【令和１年９月２５日売買】 ┃
┃ │ │【第２２２２２号】 │【所有者】 【東京都港区架空四丁目３番１号】 ┃
┃ │ │ │ 【架空不動産株式会社】 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃３ │２番所有権抹消 │令和２年１月１０日 │原因 錯誤 ┃
┃ │ │第２５０００号 │ ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃４ │所有権移転 │令和６年６月２７日 │原因 令和６年６月２７日売買 ┃
┃ │ │第３３３３３号 │所有者 東京都目黒区架空二丁目１９番８号 ┃
┃ │ │ │ 【乙 川 二 郎】 ┃
┃ ├────────────────┼───────────┼─────────────────────┨
┃付記１号 │４番登記名義人氏名変更 │令和７年８月８日 │原因 令和７年７月１日氏名変更 ┃
┃ │ │第４４４４４号 │氏名 丙 山 二 郎 ┃`);
/** 全部事項の添付(本文=【】を外した文章・下線の情報=MARKED)。src に PAGE_LIMIT を渡すと30ページ超の作り物。 */
async function fullRegistry(propertyId: string, uploadedBy: string, src: string, text?: string) {
  const url = `/uploads/test/${randomUUID()}.pdf`;
  TEXTS.set(url, text ?? (src === PAGE_LIMIT ? FULL_DOC : src).replace(/[【】]/g, ""));
  MARKED.set(url, src);
  const a = await prisma.attachment.create({
    data: {
      targetType: "property", targetId: propertyId, propertyId, type: "registry", registryCertificateType: "all",
      fileName: "x.pdf", fileUrl: url, fileSize: 1, mimeType: "application/pdf", uploadedBy,
    },
    select: { id: true },
  });
  return a.id;
}
const row = (propertyId: string) => prisma.registryOwnerCheck.findUnique({ where: { propertyId } });
const linkedNames = async (propertyId: string) =>
  (await prisma.propertyOwner.findMany({ where: { propertyId }, select: { owner: { select: { name: true } } } }))
    .map((l) => l.owner.name).sort();
async function setFresh(propertyId: string) {
  await prisma.registryOwnerCheck.update({ where: { propertyId }, data: { stale: false } });
}

async function main() {
  // ---- 1. 比べた結果: 同じ/表記の違い/違う/読めない/所有者なし ----
  await reset();
  {
    const u = await user();
    const same = await property(u);
    await link(same, await owner("山田太郎"));
    await registry(same, u, [{ name: "山田　太郎" }]);
    const notation = await property(u);
    await link(notation, await owner("高橋一郎"));
    await registry(notation, u, [{ name: "髙橋一郎" }]);
    const diff = await property(u);
    await link(diff, await owner("佐藤一郎"));
    await registry(diff, u, [{ name: "鈴木一郎" }]);
    const unreadable = await property(u);
    await link(unreadable, await owner("佐藤一郎"));
    await registry(unreadable, u, "表のない文字だけ");
    const noOwner = await property(u);
    await registry(noOwner, u, [{ name: "山田太郎" }]);
    const noRegistry = await property(u);

    const r = await runRegistryOwnerChecks(50);
    check("1a 対象5件を比べて残り0", r.processed === 5 && r.remaining === 0 && r.failed === 0, r);
    check(
      "1b 結果ごとの件数",
      r.counts.same === 1 && r.counts.same_notation === 1 && r.counts.mismatch === 1 && r.counts.unreadable === 1 && r.counts.no_owner === 1,
      r.counts,
    );
    check("1c 異体字だけ=同じ(表記の違い)", (await row(notation))?.result === "same_notation");
    check("1d 謄本の無い物件は行を作らない", (await row(noRegistry)) === null);
    const again = await runRegistryOwnerChecks(50);
    check("1e 2回目は0件", again.processed === 0, again);
  }

  // ---- 2. トリガー: 所有者の付け外し・氏名の変更・謄本の追加と削除で比べ直しの印 ----
  await reset();
  {
    const u = await user();
    const p = await property(u);
    const o1 = await owner("佐藤一郎");
    await link(p, o1);
    await registry(p, u, [{ name: "鈴木一郎" }]);
    await checkPropertyRegistryOwners(p);
    check("2a 比べたあとは印なし", (await row(p))?.stale === false);
    const o2 = await owner("佐藤花子");
    await link(p, o2);
    check("2b 所有者を足すと印", (await row(p))?.stale === true);
    await setFresh(p);
    await prisma.propertyOwner.deleteMany({ where: { propertyId: p, ownerId: o2 } });
    check("2c 所有者を外すと印", (await row(p))?.stale === true);
    await setFresh(p);
    await prisma.owner.update({ where: { id: o1 }, data: { name: "鈴木一郎" } });
    check("2d 氏名を変えると印", (await row(p))?.stale === true);
    await setFresh(p);
    await prisma.owner.update({ where: { id: o1 }, data: { updatedAt: new Date() } });
    check("2e 氏名以外の更新では印なし", (await row(p))?.stale === false);
    const a2 = await registry(p, u, [{ name: "鈴木一郎" }]);
    check("2f 謄本を足すと印", (await row(p))?.stale === true);
    await setFresh(p);
    await prisma.attachment.update({ where: { id: a2 }, data: { isDeleted: true, deletedAt: new Date() } });
    check("2g 謄本を消すと印", (await row(p))?.stale === true);
    const r = await runRegistryOwnerChecks(50);
    check("2h 印のある物件は比べ直す(氏名を直したので同じ)", r.processed === 1 && (await row(p))?.result === "same", r);
  }

  // ---- 3. このままでよい+DM を戻す・同じ謄本なら判断は残る・新しい謄本で消える ----
  await reset();
  {
    const u = await user();
    const p = await property(u, "hold");
    await link(p, await owner("佐藤一郎"));
    const a1 = await registry(p, u, [{ name: "鈴木一郎" }]);
    await checkPropertyRegistryOwners(p);
    const out = await keepRegistryOwners({ session: { id: u, role: "admin" }, propertyId: p, expectedAttachmentId: a1, restoreDm: true });
    const prop = await prisma.property.findUniqueOrThrow({ where: { id: p }, select: { dmStatus: true, version: true } });
    const logs = await prisma.changeLog.findMany({ where: { targetId: p, fieldName: "dmStatus" } });
    check("3a 判断が残り DM は送付可・版+1・履歴 hold→send", out.dmRestored && (await row(p))?.decision === "keep" && prop.dmStatus === "send" && prop.version === 2 && logs.length === 1 && logs[0].oldValue === "hold" && logs[0].newValue === "send", { out, prop, logs });
    let second409 = false;
    try {
      await keepRegistryOwners({ session: { id: u, role: "admin" }, propertyId: p, expectedAttachmentId: a1, restoreDm: true });
    } catch (e) {
      second409 = (e as { status?: number }).status === 409;
    }
    check("3b 2回目は 409", second409);
    // 同じ謄本のまま比べ直しても判断は残る
    await prisma.registryOwnerCheck.update({ where: { propertyId: p }, data: { stale: true } });
    await checkPropertyRegistryOwners(p);
    check("3c 同じ謄本なら判断は残る", (await row(p))?.decision === "keep");
    await registry(p, u, [{ name: "鈴木一郎" }]);
    await checkPropertyRegistryOwners(p);
    check("3d 新しい謄本が付いたら判断は消える", (await row(p))?.decision === null && (await row(p))?.result === "mismatch");
    const p2 = await property(u, "no_send");
    const restored = await prisma.$transaction((tx) => restoreDmSendIfHold(tx, p2, u));
    check("3e DM が未判断でなければ触らない", !restored && (await prisma.property.findUniqueOrThrow({ where: { id: p2 } })).dmStatus === "no_send");
    // 業者の名簿と同じ名前の所有者がいれば送付可に戻さず送付不可にする(2026-11-16 発注者)
    const p3 = await property(u, "hold");
    await link(p3, await owner("株式会社見本不動産"));
    await prisma.mlitAgent.create({
      data: { licenseKey: "99999901", authority: "13", licenseLabel: "東京都知事(1)第999901号", companyName: "(株)見本不動産" },
    });
    // 大文字の物件 ID(URL のまま)でも当てる(@codex #747 P2)
    const restored3 = await prisma.$transaction((tx) => restoreDmSendIfHold(tx, p3.toUpperCase(), u));
    await prisma.mlitAgent.deleteMany({ where: { licenseKey: "99999901" } });
    const after3 = await prisma.property.findUniqueOrThrow({ where: { id: p3 } });
    check("3f 業者と同じ名前の所有者がいれば送付可にせず送付不可", restored3 === "no_send" && after3.dmStatus === "no_send");
  }

  // ---- 4. 謄本の名義に直す: 外す・足す・履歴・結果・DM は保留のまま ----
  await reset();
  {
    const u = await user();
    const p = await property(u, "hold");
    const keepId = await owner("山田太郎");
    const removeId = await owner("佐藤一郎");
    await link(p, keepId, { isPrimary: true });
    await link(p, removeId, { relationship: "共有者" });
    const a = await registry(p, u, [{ name: "山田太郎" }, { name: "山田花子" }]);
    await checkPropertyRegistryOwners(p);
    const out = await replaceRegistryOwnersOnProperty({
      session: { id: u, role: "admin" },
      perms: PERMS,
      propertyId: p,
      expectedAttachmentId: a,
      expectedLinkedOwnerIds: [keepId, removeId],
      expectedRemoveOwnerIds: [removeId],
      beforeCommit: async (tx, names) => {
        await recordCheckAfterReplace(tx, p, a, names);
      },
    });
    const names = await linkedNames(p);
    const logs = await prisma.changeLog.findMany({ where: { targetTable: "property_owners", propertyId: p } });
    const unlink = logs.find((l) => l.fieldName === "_unlinked_from_property");
    check("4a 外した1名・足した1名", out.removed === 1 && out.added === 1, out);
    check("4b 物件の所有者は謄本どおり", JSON.stringify(names) === JSON.stringify(["山田太郎", "山田花子"].sort()), names);
    check(
      "4c 外した人は履歴から戻せる(所有者ID・主所有者か・関係)",
      unlink?.oldValue === removeId &&
        logs.some((l) => l.fieldName === "isPrimary" && l.oldValue === "false") &&
        logs.some((l) => l.fieldName === "relationship" && l.oldValue === "共有者"),
      logs,
    );
    check("4d 外した人の記録そのものは残る", (await prisma.owner.count({ where: { id: removeId } })) === 1);
    const r = await row(p);
    check("4e 比べ直した結果は同じ・印なし", r?.result === "same" && r?.stale === false, r);
    check("4f DM は保留のまま", (await prisma.property.findUniqueOrThrow({ where: { id: p } })).dmStatus === "hold");
  }

  // ---- 5. 途中で失敗したら何も変わらない ----
  await reset();
  {
    const u = await user();
    const p = await property(u);
    const removeId = await owner("佐藤一郎");
    await link(p, removeId);
    const a = await registry(p, u, [{ name: "鈴木一郎" }]);
    let threw = false;
    try {
      await replaceRegistryOwnersOnProperty({
        session: { id: u, role: "admin" },
        perms: PERMS,
        propertyId: p,
        expectedAttachmentId: a,
        expectedLinkedOwnerIds: [removeId],
        expectedRemoveOwnerIds: [removeId],
        beforeCommit: async () => {
          throw new Error("boom");
        },
      });
    } catch {
      threw = true;
    }
    const names = await linkedNames(p);
    check("5a 失敗したら外した人も足した人も元どおり", threw && JSON.stringify(names) === JSON.stringify(["佐藤一郎"]), names);
    check("5b 失敗したら新しい所有者も作られない", (await prisma.owner.count({ where: { name: "鈴木一郎" } })) === 0);
    check("5c 失敗したら履歴も残らない", (await prisma.changeLog.count({ where: { propertyId: p } })) === 0);
  }

  // ---- 6. 確認画面のあとに所有者が変わったら 409・メモのある人は外さない・余分な人だけを外す ----
  await reset();
  {
    const u = await user();
    const p = await property(u);
    const o1 = await owner("山田太郎");
    const extra = await owner("山田花子");
    await link(p, o1);
    await link(p, extra);
    const a = await registry(p, u, [{ name: "山田太郎" }]);
    const added = await owner("田中一郎");
    await link(p, added); // 確認画面のあとに足された
    let status = 0;
    try {
      await replaceRegistryOwnersOnProperty({
        session: { id: u, role: "admin" }, perms: PERMS, propertyId: p, expectedAttachmentId: a,
        expectedLinkedOwnerIds: [o1, extra], expectedRemoveOwnerIds: [extra],
      });
    } catch (e) {
      status = (e as { status?: number }).status ?? -1;
    }
    check("6a 所有者が変わっていたら 409", status === 409, status);
    await prisma.propertyOwner.deleteMany({ where: { propertyId: p, ownerId: added } });

    await prisma.propertyOwner.updateMany({ where: { propertyId: p, ownerId: extra }, data: { note: "鍵は管理会社" } });
    status = 0;
    try {
      await replaceRegistryOwnersOnProperty({
        session: { id: u, role: "admin" }, perms: PERMS, propertyId: p, expectedAttachmentId: a,
        expectedLinkedOwnerIds: [o1, extra], expectedRemoveOwnerIds: [extra],
      });
    } catch (e) {
      status = (e as { status?: number }).status ?? -1;
    }
    check("6b メモのある人は外さない(409・何も変えない)", status === 409 && (await linkedNames(p)).length === 2, status);

    await prisma.propertyOwner.updateMany({ where: { propertyId: p, ownerId: extra }, data: { note: null } });
    const out = await replaceRegistryOwnersOnProperty({
      session: { id: u, role: "admin" }, perms: PERMS, propertyId: p, expectedAttachmentId: a,
      expectedLinkedOwnerIds: [o1, extra], expectedRemoveOwnerIds: [extra],
    });
    check("6c 足す人がいなくても外す", out.removed === 1 && out.added === 0 && JSON.stringify(await linkedNames(p)) === JSON.stringify(["山田太郎"]), out);
  }

  // ---- 7. すでに比べ直し待ちの行でも、比べている最中の氏名の変更は待たされ、印が残る(@codex #678 R1) ----
  await reset();
  {
    const u = await user();
    const p = await property(u);
    const o = await owner("佐藤一郎");
    await link(p, o);
    await registry(p, u, [{ name: "鈴木一郎" }]);
    await checkPropertyRegistryOwners(p);
    await prisma.registryOwnerCheck.update({ where: { propertyId: p }, data: { stale: true } });
    let renamed = false;
    let renamePromise: Promise<unknown> | null = null;
    await prisma.$transaction(async (tx) => {
      // 比べる処理と同じく、結果の行を押さえてから(古い)氏名を読んだ状態
      await tx.$queryRaw`SELECT 1 FROM registry_owner_checks WHERE property_id = ${p}::uuid FOR UPDATE`;
      renamePromise = prisma.owner.update({ where: { id: o }, data: { name: "鈴木一郎" } }).then(() => {
        renamed = true;
      });
      await new Promise((r) => setTimeout(r, 500));
      check("7a 氏名の変更は比べている処理の確定を待つ", renamed === false);
      await tx.registryOwnerCheck.update({ where: { propertyId: p }, data: { stale: false, result: "mismatch" } });
    });
    await renamePromise;
    check("7b 変更のあとは比べ直し待ちに戻る", renamed && (await row(p))?.stale === true);
  }

  // ---- 8. 思わぬ失敗(一時的な故障)は比べ直し待ちのまま残し、前の結果も消さない(@codex #679 R1) ----
  await reset();
  {
    const u = await user();
    const bad = await property(u);
    await link(bad, await owner("佐藤一郎"));
    // 前に一度「違う」と比べてある物件の謄本の保存場所が、一時的に壊れた
    const brokenUrl = `/uploads/broken/${randomUUID()}.pdf`;
    const okUrl = brokenUrl.replace("/broken/", "/ok/");
    TEXTS.set(okUrl, registryText([{ name: "鈴木一郎" }]));
    await prisma.attachment.create({
      data: {
        targetType: "property", targetId: bad, propertyId: bad, type: "registry", registryCertificateType: "owner",
        fileName: "x.pdf", fileUrl: okUrl, fileSize: 1, mimeType: "application/pdf", uploadedBy: u,
      },
    });
    await checkPropertyRegistryOwners(bad);
    await prisma.$executeRawUnsafe(`UPDATE attachments SET file_url = $1 WHERE property_id = $2::uuid`, brokenUrl, bad);
    // (保存先の文字列はトリガーの対象外=比べ直し待ちは手で立てる)
    await prisma.registryOwnerCheck.update({ where: { propertyId: bad }, data: { stale: true } });
    const r1 = await runRegistryOwnerChecks(50);
    const after1 = await row(bad);
    check("8a 失敗は数え、比べ直し待ちのまま・前の結果(違う)は残す", r1.failed === 1 && after1?.stale === true && after1?.result === "mismatch", { r1, after1 });
    // 夜の自動は1時間後回し、画面のボタンは今すぐ試す
    const jstNow = new Date(Date.now() + 9 * 3600_000);
    let night3 = Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate(), 3) - 9 * 3600_000;
    if (night3 > Date.now()) night3 -= 24 * 3600_000;
    const nightly = await runNightlyRegistryOwnerChecks(new Date(night3));
    check("8b 夜の自動は失敗したばかりの物件を後回しにする", "processed" in nightly && nightly.processed === 0, nightly);
    const r2 = await runRegistryOwnerChecks(50);
    check("8c 画面のボタンはもう一度試す", r2.processed === 1 && r2.failed === 1, r2);
    // 故障が直れば、次に比べたとき結果が確定する
    await prisma.$executeRawUnsafe(`UPDATE attachments SET file_url = $1 WHERE property_id = $2::uuid`, okUrl, bad);
    await prisma.registryOwnerCheck.update({ where: { propertyId: bad }, data: { stale: true } });
    const r3 = await runRegistryOwnerChecks(50);
    check("8d 直れば比べられる", r3.processed === 1 && r3.failed === 0 && (await row(bad))?.stale === false, r3);
  }

  // ---- 9. 夜の自動の比べ: 日本時間 2〜5時だけ・1回の上限・1晩の上限 ----
  await reset();
  {
    const u = await user();
    const ids: string[] = [];
    for (let i = 0; i < NIGHTLY_REGISTRY_OWNER_CHECK.perTick + 5; i++) {
      const p = await property(u);
      await link(p, await owner("佐藤一郎"));
      await registry(p, u, [{ name: "佐藤一郎" }]);
      ids.push(p);
    }
    // 日本時間 1:59(=UTC 16:59)は動かない、3:00(=UTC 18:00)は動く
    const before = await runNightlyRegistryOwnerChecks(new Date(Date.UTC(2026, 10, 8, 16, 59)));
    check("9a 枠の外は動かない", "skipped" in before && before.skipped === "outside_window", before);
    const afterWindow = await runNightlyRegistryOwnerChecks(new Date(Date.UTC(2026, 10, 8, 20, 0)));
    check("9b 5時を過ぎたら動かない", "skipped" in afterWindow && afterWindow.skipped === "outside_window", afterWindow);
    // 夜の枠の中の時刻=「今」より前の夜(日本時間)の 3:00。比べた件数は checked_at>=その夜の2:00 で数える
    // (今比べた行は必ずその夜の2:00より後=数えに入る)。
    const jstNow = new Date(Date.now() + 9 * 3600_000);
    let night3 = Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate(), 3) - 9 * 3600_000;
    if (night3 > Date.now()) night3 -= 24 * 3600_000;
    const t1 = await runNightlyRegistryOwnerChecks(new Date(night3));
    check("9c 1回は perTick 件まで", "processed" in t1 && t1.processed === NIGHTLY_REGISTRY_OWNER_CHECK.perTick && t1.counts.same === NIGHTLY_REGISTRY_OWNER_CHECK.perTick, t1);
    const t2 = await runNightlyRegistryOwnerChecks(new Date(night3), { perNight: NIGHTLY_REGISTRY_OWNER_CHECK.perTick + 2 });
    check("9d 1晩の上限までの残りだけ比べる", "processed" in t2 && t2.processed === 2 && t2.doneTonight === NIGHTLY_REGISTRY_OWNER_CHECK.perTick + 2, t2);
    const t3 = await runNightlyRegistryOwnerChecks(new Date(night3), { perNight: NIGHTLY_REGISTRY_OWNER_CHECK.perTick + 2 });
    check("9e 上限に達したらその夜はもう動かない", "skipped" in t3 && t3.skipped === "nightly_cap", t3);
    const t4 = await runNightlyRegistryOwnerChecks(new Date(night3), { deadline: Date.now() - 1 });
    check("9f 持ち時間が無ければ始めない", "skipped" in t4 && t4.skipped === "no_time", t4);
    void ids;
  }

  // ---- 10. 品質チェックの警告: 取得済+違う+未判断+比べ直し待ちでない だけ・DM で重さが分かれる ----
  await reset();
  {
    const u = await user();
    const send = await property(u, "send");
    const hold = await property(u, "hold");
    const kept = await property(u, "send");
    const staleP = await property(u, "send");
    for (const p of [send, hold, kept, staleP]) {
      await link(p, await owner("佐藤一郎"));
      await registry(p, u, [{ name: "鈴木一郎" }]);
      await checkPropertyRegistryOwners(p);
    }
    await prisma.registryOwnerCheck.update({ where: { propertyId: kept }, data: { decision: "keep" } });
    await prisma.registryOwnerCheck.update({ where: { propertyId: staleP }, data: { stale: true } });
    const ruleIds = async (code: string) => {
      const rule = QUALITY_RULES.find((r) => r.code === code)!;
      return (await prisma.property.findMany({ where: { isArchived: false, ...rule.where }, select: { id: true } })).map((p) => p.id);
    };
    const err = await ruleIds("REGISTRY_OWNER_MISMATCH_DM_SEND");
    const warn = await ruleIds("REGISTRY_OWNER_MISMATCH");
    check("10a DM 送付可はエラーの決まりだけ", JSON.stringify(err) === JSON.stringify([send]), err);
    check("10b 保留は警告の決まりだけ", JSON.stringify(warn) === JSON.stringify([hold]), warn);
    const warnAll = (await prisma.property.findMany({ where: { isArchived: false, ...qualityWarningWhere({ gaijiOwnerIds: [] }) }, select: { id: true } })).map((p) => p.id);
    check("10c 警告ありのみにも入る(同じ定義)", warnAll.includes(send) && warnAll.includes(hold), warnAll);
    await prisma.property.update({ where: { id: hold }, data: { registryStatus: "unconfirmed" } });
    check("10d 登記が取得済でなければ出さない", (await ruleIds("REGISTRY_OWNER_MISMATCH")).length === 0);
  }

  // ---- 11. 謄本1件の読み込みの時間切れ(20秒): 読めないで確定させず、比べ直し待ちのまま・前の結果は残す ----
  await reset();
  {
    const u = await user();
    const slow = await property(u);
    await link(slow, await owner("佐藤一郎"));
    const attachmentId = await registry(slow, u, [{ name: "鈴木一郎" }]);
    READ_TIMEOUTS.length = 0;
    await checkPropertyRegistryOwners(slow);
    check("11a 比べるときは20秒の上限を渡す", READ_TIMEOUTS.length === 1 && READ_TIMEOUTS[0] === REGISTRY_OWNER_READ_TIMEOUT_MS && REGISTRY_OWNER_READ_TIMEOUT_MS === 20_000, READ_TIMEOUTS);
    // 同じ謄本の中身が、次に読むときは時間内に読み終わらない
    const url = (await prisma.attachment.findUniqueOrThrow({ where: { id: attachmentId }, select: { fileUrl: true } })).fileUrl;
    TEXTS.set(url, HANG);
    await prisma.registryOwnerCheck.update({ where: { propertyId: slow }, data: { stale: true } });
    const r = await runRegistryOwnerChecks(50);
    const after = await row(slow);
    check("11b 時間切れは失敗と数え、読めないにしない・前の結果(違う)は残す", r.failed === 1 && after?.stale === true && after?.result === "mismatch", { r, after });
  }

  // ---- 12. 違いの種類(2026-11-09): 違うときだけ記号と人数を残す・種類の無い「違う」は比べ直す ----
  await reset();
  {
    const u = await user();
    // (謄本にだけいる人がいると自動で足されるので、ここはシステムに1人多い物件で見る)
    const diff = await property(u);
    await link(diff, await owner("高橋一郎"));
    await link(diff, await owner("佐藤花子"));
    await registry(diff, u, [{ name: "髙橋一郎" }]);
    const same = await property(u);
    await link(same, await owner("山田太郎"));
    await registry(same, u, [{ name: "山田太郎" }]);
    await runRegistryOwnerChecks(50);
    const d = await row(diff);
    check("12a 違うときは種類の記号と人数だけ(+自動の登録の印)", d?.result === "mismatch" && d?.diffKind === "kanji,count:1:2,autoadd,entries" && d?.diffRank === 4, d);
    const s = await row(same);
    check("12b 同じなら種類は空(登記上の記載の印だけ)", s?.result === "same" && s?.diffKind === "entries" && s?.diffRank === null, s);

    // 種類を残す前に比べた「違う」の行(=今ある行)は、比べ直し待ちに数え、比べ直すと埋まる
    await prisma.registryOwnerCheck.update({ where: { propertyId: diff }, data: { diffKind: null, diffRank: null } });
    const kept = await property(u);
    await link(kept, await owner("佐藤一郎"));
    await registry(kept, u, [{ name: "鈴木一郎" }]);
    await checkPropertyRegistryOwners(kept);
    await prisma.registryOwnerCheck.update({ where: { propertyId: kept }, data: { diffKind: "entries", diffRank: null, decision: "keep" } });
    const r = await runRegistryOwnerChecks(50);
    check("12c 種類の無い未判断の「違う」だけを比べ直す(判断済みは比べない)", r.processed === 1 && r.counts.mismatch === 1 && r.remaining === 0, r);
    check("12d 比べ直すと種類が埋まる", (await row(diff))?.diffKind === "kanji,count:1:2,autoadd,entries");
    check("12e 判断済みの行はそのまま", (await row(kept))?.diffKind === "entries" && (await row(kept))?.decision === "keep");
  }

  // ---- 13. 所有者が200人を超える物件でも直せる(2026-11-09・200人の上限で止まっていた) ----
  await reset();
  {
    const u = await user();
    const p = await property(u);
    const many: string[] = [];
    for (let i = 0; i < 260; i++) {
      const id = await owner(`共有者${String(i).padStart(3, "0")}`);
      await link(p, id, { isPrimary: i === 0 });
      many.push(id);
    }
    const a = await registry(p, u, [{ name: "山田太郎" }]);
    await checkPropertyRegistryOwners(p);
    const started = Date.now();
    const out = await replaceRegistryOwnersOnProperty({
      session: { id: u, role: "admin" },
      perms: PERMS,
      propertyId: p,
      expectedAttachmentId: a,
      expectedLinkedOwnerIds: many,
      expectedRemoveOwnerIds: many,
      beforeCommit: async (tx, names) => {
        await recordCheckAfterReplace(tx, p, a, names);
      },
    });
    const elapsed = Date.now() - started;
    const unlinked = await prisma.changeLog.count({ where: { propertyId: p, fieldName: "_unlinked_from_property" } });
    const primaryLog = await prisma.changeLog.count({ where: { propertyId: p, fieldName: "isPrimary", oldValue: "true" } });
    check("13a 260人を外して1人を足す", out.removed === 260 && out.added === 1, out);
    check("13b 物件の所有者は謄本どおり", JSON.stringify(await linkedNames(p)) === JSON.stringify(["山田太郎"]));
    check("13c 外した全員を履歴から戻せる(主所有者だった印も)", unlinked === 260 && primaryLog === 1, { unlinked, primaryLog });
    check("13d 外した人の記録そのものは残る", (await prisma.owner.count({ where: { id: { in: many } } })) === 260);
    check("13e トランザクションの持ち時間(30秒)に余裕で収まる", elapsed < 10_000, elapsed);
    check("13f 比べ直した結果は同じ", (await row(p))?.result === "same");
  }

  // ---- 14. 謄本にだけいる人を自動で登録(2026-11-10): 足すだけ・外さない・住所を変えない・DM は保留のまま ----
  await reset();
  {
    // 実行者=その謄本を添付した人(今も有効で、自分で謄本から所有者を反映できるときだけ)
    const mkUser = async (role: string, active: boolean, createdAt: string) => {
      const id = randomUUID();
      await prisma.$executeRawUnsafe(
        `INSERT INTO users (id, email, name, password_hash, created_at, updated_at, role, is_active) VALUES ($1::uuid, $2, 'x', 'x', $3::timestamp, now(), $4::"Role", $5)`,
        id, `${id}@x.test`, createdAt, role, active,
      );
      return id;
    };
    const u = await mkUser("office_staff", true, "2025-01-01");

    // a) 別の人: 謄本の人を足し、システムの人は外さない・住所はそのまま
    const changed = await property(u, "hold");
    const sato = await owner("佐藤一郎", "大阪府大阪市北区梅田一丁目1番1号(システムで直した住所)");
    await link(changed, sato, { isPrimary: true });
    await registry(changed, u, [{ name: "鈴木一郎", address: "東京都港区芝公園四丁目2番8号" }]);
    // b) 人数が違う: 多い人だけ足す
    const more = await property(u, "hold");
    await link(more, await owner("山田太郎"));
    await registry(more, u, [{ name: "山田太郎" }, { name: "田中花子" }]);
    // c) 漢字1字の違い(表記の違い・異体字の表に無い字): 足さない=人が確かめる
    const partial = await property(u, "hold");
    await link(partial, await owner("山田太郎"));
    await registry(partial, u, [{ name: "山田太朗" }]);
    // d) このままでよい(同じ謄本): 足さない
    const kept = await property(u, "hold");
    await link(kept, await owner("佐藤次郎"));
    await registry(kept, u, [{ name: "鈴木次郎" }]);
    await checkPropertyRegistryOwners(kept);
    await prisma.registryOwnerCheck.update({ where: { propertyId: kept }, data: { decision: "keep", stale: true } });

    const r = await runRegistryOwnerChecks(50);
    check(
      "14a 違う2件に足した(人数も)・別の人は足したあと自動で外した(2026-11-15)・失敗なし・残り0",
      r.counts.auto_added === 2 && r.counts.auto_added_people === 2 && r.counts.auto_removed === 1 &&
        r.counts.auto_removed_people === 1 && r.failed === 0 && r.remaining === 0,
      r,
    );
    // 2026-11-15 発注者「外してよい」: 謄本の人を足したあと、システムにだけ残った人(前の持ち主)を外す
    check("14b 別の人: 謄本の人を足し、システムの人は自動で外れる", JSON.stringify(await linkedNames(changed)) === JSON.stringify(["鈴木一郎"]), await linkedNames(changed));
    const satoNow = await prisma.owner.findUniqueOrThrow({ where: { id: sato } });
    const satoUnlink = await prisma.changeLog.findFirst({ where: { propertyId: changed, fieldName: "_unlinked_from_property", oldValue: sato } });
    check("14c 外した人の所有者の情報(住所)は残り、外した記録は「自動」", satoNow.address === "大阪府大阪市北区梅田一丁目1番1号(システムで直した住所)" && satoUnlink?.source === "auto", { satoNow, satoUnlink });
    const suzuki = await prisma.owner.findFirstOrThrow({ where: { name: "鈴木一郎" } });
    check("14d 足した人は謄本の住所", suzuki.address === "東京都港区芝公園四丁目2番8号", suzuki.address);
    const rc = await row(changed);
    check("14e 比べ直した結果を残す(外したあと同じ・比べ直し待ちでない)", rc?.result === "same" && rc?.stale === false && rc?.decision === null, rc);
    check("14f DM は保留のまま", (await prisma.property.findUniqueOrThrow({ where: { id: changed } })).dmStatus === "hold");
    check("14g 人数が違う: 多い人だけ足して同じになる", JSON.stringify(await linkedNames(more)) === JSON.stringify(["山田太郎", "田中花子"].sort()) && (await row(more))?.result === "same");
    check("14h 表記だけの違いの人は足さない(印つきの違う)", JSON.stringify(await linkedNames(partial)) === JSON.stringify(["山田太郎"]) && (await row(partial))?.diffKind?.split(",").includes("autoadd") === true);
    check("14i このままでよいの物件には足さない", JSON.stringify(await linkedNames(kept)) === JSON.stringify(["佐藤次郎"]) && (await row(kept))?.decision === "keep");
    const jobs = await prisma.importJob.findMany({ where: { fileName: "謄本にだけいる人を自動で登録" }, select: { executedBy: true } });
    check("14j 取込記録は固定の名前・実行者は謄本を添付した人", jobs.length === 2 && jobs.every((j) => j.executedBy === u), jobs);
    const again = await runRegistryOwnerChecks(50);
    check("14k 2回目は何もしない", again.processed === 0, again);

    // 足して「同じ」になった物件で、人が足された人を外す → 同じ謄本のあいだは足し直さない(@codex #688 R2)
    const tanaka = await prisma.owner.findFirstOrThrow({ where: { name: "田中花子" } });
    await prisma.propertyOwner.deleteMany({ where: { propertyId: more, ownerId: tanaka.id } });
    const rRemoved = await runRegistryOwnerChecks(50);
    const moreRow = await row(more);
    check(
      "14n 外した人は同じ謄本のあいだは足し直さない・一覧に出る(違う・未判断・印つき)",
      rRemoved.processed === 1 && !rRemoved.counts.auto_added && JSON.stringify(await linkedNames(more)) === JSON.stringify(["山田太郎"]) &&
        moreRow?.result === "mismatch" && moreRow?.decision === null && moreRow?.stale === false && moreRow?.diffKind?.split(",").includes("autoadd") === true,
      { rRemoved, moreRow },
    );
    const rAgain = await runRegistryOwnerChecks(50);
    check("14o そのあとも比べ直しに回らない", rAgain.processed === 0, rAgain);
    // 新しい謄本が付いたら、もう一度比べて足す
    await registry(more, u, [{ name: "山田太郎" }, { name: "田中花子" }]);
    const rNew = await runRegistryOwnerChecks(50);
    check("14p 新しい謄本ではまた足す", rNew.counts.auto_added === 1 && (await linkedNames(more)).includes("田中花子"), rNew);

    // e) この仕組みより前に比べた「違う」(印なし)は比べ直しに回り、そこで足す
    const old = await property(u, "hold");
    await link(old, await owner("佐藤三郎"));
    await registry(old, u, [{ name: "鈴木三郎" }]);
    await checkPropertyRegistryOwners(old);
    await prisma.registryOwnerCheck.update({ where: { propertyId: old }, data: { diffKind: "different" } });
    const r2 = await runRegistryOwnerChecks(50);
    check("14l 印の無い未判断の違うは比べ直して足す", r2.processed === 1 && r2.counts.auto_added === 1 && (await linkedNames(old)).includes("鈴木三郎"), r2);

    // f) 謄本を添付した人が所有者を書けない・止められた=自動では足さない(人が確かめる)。比べ直しにも回さない
    const noPerm = await mkUser("office_staff", true, "2025-02-01");
    NO_PERMS.add(noPerm);
    const inactive = await mkUser("admin", false, "2025-03-01");
    const byNoPerm = await property(u, "hold");
    await link(byNoPerm, await owner("佐藤四郎"));
    await registry(byNoPerm, noPerm, [{ name: "鈴木四郎" }]);
    const byInactive = await property(u, "hold");
    await link(byInactive, await owner("佐藤五郎"));
    await registry(byInactive, inactive, [{ name: "鈴木五郎" }]);
    const r3 = await runRegistryOwnerChecks(50);
    check(
      "14m 添付した人が反映できなければ足さない・失敗にしない・印つきで残りに数えない",
      r3.processed === 2 && r3.failed === 0 && !r3.counts.auto_added && r3.remaining === 0 &&
        JSON.stringify(await linkedNames(byNoPerm)) === JSON.stringify(["佐藤四郎"]) &&
        JSON.stringify(await linkedNames(byInactive)) === JSON.stringify(["佐藤五郎"]) &&
        (await row(byNoPerm))?.diffKind?.split(",").includes("autoadd") === true && (await row(byNoPerm))?.stale === false,
      { r3, row: await row(byNoPerm) },
    );
    NO_PERMS.clear();
  }

  // ---- 15. 外字の組(2026-11-11 昼 実機確認): 一覧の種類を比べ直しでそろえる・直してもシステムの人を残す ----
  await reset();
  {
    const G = String.fromCharCode(0xe0a6); // 謄本の外字(私用領域)
    const u = await user();
    // 実機の形: 前からいた普通の字の人+外字のまま自動で入った人/謄本は外字の1名
    const p = await property(u, "hold");
    const otsuka = await owner("大塚一郎", "東京都世田谷区見本一丁目1番1号(システムの住所)");
    const gaijiOwner = await owner(`大${G}一郎`);
    await link(p, otsuka, { isPrimary: true });
    await link(p, gaijiOwner);
    const a = await registry(p, u, [{ name: `大${G}一郎` }]);
    await checkPropertyRegistryOwners(p);
    // 外字を見分ける前に比べた形に戻す(種類=人数だけ・自動の登録は済み・比べた時刻は前)
    await prisma.$executeRawUnsafe(
      `UPDATE registry_owner_checks SET diff_kind = 'count:1:2,autoadd,entries', diff_rank = 4, checked_at = '2026-11-10 12:00:00' WHERE property_id = $1::uuid`,
      p,
    );
    // 外字を見分ける前に比べた、外字の無い「違う」でも、判断済み(このままでよい)は比べ直さない
    const keptOld = await property(u, "hold");
    await link(keptOld, await owner("佐藤六郎"));
    await registry(keptOld, u, [{ name: "鈴木六郎" }]);
    await checkPropertyRegistryOwners(keptOld);
    await prisma.$executeRawUnsafe(
      `UPDATE registry_owner_checks SET decision = 'keep', diff_kind = 'different,autoadd,entries', checked_at = '2026-11-10 12:00:00' WHERE property_id = $1::uuid`,
      keptOld,
    );

    const r = await runRegistryOwnerChecks(50);
    const rp = await row(p);
    check(
      "15a 外字を見分ける前の未判断の違うは1回比べ直し、一覧の種類に外字が入る(自動では足さない)",
      r.processed === 1 && !r.counts.auto_added && r.remaining === 0 &&
        rp?.result === "mismatch" && rp?.diffKind === "gaiji,count:1:2,autoadd,entries" && rp?.stale === false,
      { r, rp },
    );
    const again = await runRegistryOwnerChecks(50);
    check("15b 比べ直したあとは回らない", again.processed === 0, again);

    // 謄本の名義に直す: 外字の組の大塚さんは残り、システムだけ(外字のまま入った人)は今までどおり外れる
    const out = await replaceRegistryOwnersOnProperty({
      session: { id: u, role: "admin" },
      perms: PERMS,
      propertyId: p,
      expectedAttachmentId: a,
      expectedLinkedOwnerIds: [otsuka, gaijiOwner],
      expectedRemoveOwnerIds: [gaijiOwner],
    });
    const otsukaNow = await prisma.owner.findUniqueOrThrow({ where: { id: otsuka } });
    check(
      "15c 外字の組のシステムの人は名前・住所そのまま残り、外字の人は足さない",
      out.removed === 1 && out.added === 0 &&
        JSON.stringify(await linkedNames(p)) === JSON.stringify(["大塚一郎"]) &&
        otsukaNow.name === "大塚一郎" && otsukaNow.address === "東京都世田谷区見本一丁目1番1号(システムの住所)",
      { out, names: await linkedNames(p), otsukaNow },
    );

    // 外字の組だけ=直す中身が無い(何も変えない)
    const only = await property(u, "hold");
    const otsuka2 = await owner("大塚一郎");
    await link(only, otsuka2);
    const a2 = await registry(only, u, [{ name: `大${G}一郎` }]);
    let status: number | undefined;
    try {
      await replaceRegistryOwnersOnProperty({
        session: { id: u, role: "admin" },
        perms: PERMS,
        propertyId: only,
        expectedAttachmentId: a2,
        expectedLinkedOwnerIds: [otsuka2],
        expectedRemoveOwnerIds: [],
      });
    } catch (e) {
      status = (e as { status?: number }).status;
    }
    check(
      "15d 外字の組だけの物件は直しても何も変えない(409)",
      status === 409 && JSON.stringify(await linkedNames(only)) === JSON.stringify(["大塚一郎"]),
      { status, names: await linkedNames(only) },
    );
  }

  // ---- 16. 登記上の記載の後追い(2026-11-12 第2回): 比べるついでに、所有者事項の行ごとの住所と持分を記録する ----
  {
    await reset();
    const u = await user();
    /** 3列(住所・持分・氏名)の所有者事項。同じ人が住所違い・持分ごとに3行+別の人1行 */
    const shareText = [
      "2026/09/15 10:00 登記情報提供サービス。",
      "東京都千代田区丸の内一丁目1-1 所有者事項 （土地）",
      "┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓",
      "┃ 所 有 者 ┃",
      "┠──────────────┬─────┬─────────┨",
      "┃ 住 所 │ 持 分 │ 氏 名 ┃",
      "┠──────────────┼─────┼─────────┨",
      "┃東京都港区見本一丁目1番1号 │１０分の２ │山田太郎 ┃",
      "┠──────────────┼─────┼─────────┨",
      "┃埼玉県さいたま市見本区二丁目2番2号 │１０分の３ │山田花子 ┃",
      "┠──────────────┼─────┼─────────┨",
      "┃埼玉県さいたま市見本区二丁目2番2号 │１０分の３ │山田太郎 ┃",
      "┠──────────────┼─────┼─────────┨",
      "┃神奈川県横浜市見本区三丁目3番3号 │１０分の２ │山田　太郎 ┃",
      "┗━━━━━━━━━━━━━━┷━━━━━┷━━━━━━━━━┛",
      "",
      "-- 1 of 1 --",
    ].join("\n");
    const p = await property(u);
    const taro = await owner("山田太郎", "神奈川県横浜市見本区三丁目3番3号");
    await link(p, taro);
    // 山田花子はまだ登録されていない(行は当たらない=捨てる)。別の人も1人つながっている
    const other = await owner("鈴木一郎");
    await link(p, other);
    const att = await registry(p, u, shareText);
    await setFresh(p).catch(() => undefined);

    await checkPropertyRegistryOwners(p);
    const entries = async (ownerId: string) =>
      prisma.propertyOwnerRegistryEntry.findMany({
        where: { propertyOwner: { propertyId: p, ownerId } },
        orderBy: { position: "asc" },
        select: { address: true, shareNum: true, shareDen: true, sourceAttachmentId: true },
      });
    const taroEntries = await entries(taro);
    check(
      "16a 同じ人の3行が、行の順のまま記録される(住所違い・持分ごと・読んだ添付つき)",
      taroEntries.length === 3 &&
        taroEntries.map((e) => `${e.shareNum}/${e.shareDen}`).join(",") === "2/10,3/10,2/10" &&
        taroEntries[0].address === "東京都港区見本一丁目1番1号" &&
        taroEntries[2].address === "神奈川県横浜市見本区三丁目3番3号" &&
        taroEntries.every((e) => e.sourceAttachmentId === att),
      taroEntries,
    );
    check("16b 所有者事項に載っていない人には行を作らない", (await entries(other)).length === 0);
    const r1 = await row(p);
    check(
      "16c 結果の行に「記録を試し終えた」印が付く(種類の文言には出さない)",
      !!r1?.diffKind?.split(",").includes("entries") && r1?.stale === false,
      r1,
    );
    check("16d 所有者の住所は書き換えない(記録するだけ)",
      (await prisma.owner.findUnique({ where: { id: taro }, select: { address: true } }))?.address ===
        "神奈川県横浜市見本区三丁目3番3号");

    // 印の無い行(この仕組みより前に比べた行)は、結果が「同じ」でも1回だけ比べ直しに回る
    await reset();
    const u2 = await user();
    const q = await property(u2);
    const qo = await owner("佐藤次郎");
    await link(q, qo);
    await registry(q, u2, [{ name: "佐藤次郎" }]);
    await prisma.registryOwnerCheck.upsert({
      where: { propertyId: q },
      create: { propertyId: q, result: "same", stale: false },
      update: { result: "same", stale: false, diffKind: null },
    });
    const before = await runRegistryOwnerChecks(50);
    const r2 = await row(q);
    const again = await runRegistryOwnerChecks(50);
    check(
      "16e 印の無い「同じ」の行は1回比べ直され、印が付いたら対象から外れる",
      before.processed >= 1 && r2?.result === "same" && !!r2?.diffKind?.includes("entries") && again.processed === 0 && again.remaining === 0,
      { before, r2, again },
    );

    // 読めない謄本・行が1つも当たらない物件も、試し終えた印で止まる(毎晩読み直さない)
    await reset();
    const u3 = await user();
    const z = await property(u3);
    const zo = await owner("高橋三郎");
    await link(z, zo);
    await registry(z, u3, [{ name: "まったく別の人" }]);
    await checkPropertyRegistryOwners(z);
    const rz = await row(z);
    check(
      "16f 行が1つも当たらない物件も印が付く(行は作られない)",
      !!rz?.diffKind?.split(",").includes("entries") &&
        (await prisma.propertyOwnerRegistryEntry.count({ where: { propertyOwner: { propertyId: z } } })) === 0,
      rz,
    );

    // 名義の確認が「表記の違い(同じ人)」とする書き方の違いでも、その人の行を記録する
    // (当て方を名義の確認と同じそろえ方にしている・内部レビュー P2)
    await reset();
    const u4 = await user();
    const c = await property(u4);
    const corp = await owner("(株)見本商事");
    await link(c, corp);
    await registry(c, u4, [{ name: "株式会社見本商事", address: "東京都港区見本一丁目9番9号" }]);
    const rcResult = await checkPropertyRegistryOwners(c);
    const corpEntries = await prisma.propertyOwnerRegistryEntry.findMany({
      where: { propertyOwner: { propertyId: c, ownerId: corp } },
      select: { address: true },
    });
    check(
      "16g 表記の違いだけの人((株)と株式会社)にも行を記録する",
      rcResult === "same_notation" && corpEntries.length === 1 && corpEntries[0].address === "東京都港区見本一丁目9番9号",
      { rcResult, corpEntries },
    );

    // 「謄本の名義に直す」の直後に、同じトランザクションで行が入る(読み直しを待たない)
    await reset();
    const u5 = await user();
    const rp = await property(u5);
    const stay = await owner("山田太郎");
    const gone = await owner("古い人");
    await link(rp, stay);
    await link(rp, gone);
    const rpAtt = await registry(rp, u5, [
      { name: "山田太郎", address: "東京都港区見本一丁目1番1号" },
      { name: "山田太郎", address: "神奈川県横浜市見本区三丁目3番3号" },
      { name: "新しい人", address: "千葉県千葉市見本区四丁目4番4号" },
    ]);
    await checkPropertyRegistryOwners(rp);
    await replaceRegistryOwnersOnProperty({
      session: { id: u5, role: "admin" },
      perms: PERMS as never,
      propertyId: rp,
      expectedAttachmentId: rpAtt,
      expectedLinkedOwnerIds: [stay, gone],
      expectedRemoveOwnerIds: [gone],
      beforeCommit: async (tx, registryNames, registryRows) => {
        await recordCheckAfterReplace(tx, rp, rpAtt, registryNames, registryRows);
      },
    });
    const afterReplace = await prisma.propertyOwnerRegistryEntry.findMany({
      where: { propertyOwner: { propertyId: rp } },
      orderBy: { position: "asc" },
      select: { address: true, propertyOwner: { select: { owner: { select: { name: true } } } } },
    });
    const rpRow = await row(rp);
    check(
      "16h 謄本の名義に直すの直後に、残った人の2行と足した人の1行が入り、印も付く",
      afterReplace.length === 3 &&
        afterReplace.filter((e) => e.propertyOwner.owner.name === "山田太郎").length === 2 &&
        afterReplace.filter((e) => e.propertyOwner.owner.name === "新しい人").length === 1 &&
        !!rpRow?.diffKind?.split(",").includes("entries") && rpRow?.stale === false,
      { names: afterReplace.map((e) => e.propertyOwner.owner.name), rpRow },
    );
  }

  // ---- 17. システムにだけいる人を自動で外す(2026-11-15 発注者「外してよい」) ----
  {
    const u = await user();
    // 17a 謄本の人が全員いて余分な人が1人 → 外れて「同じ」・履歴は「自動」・所有者の情報は残る
    const pa = await property(u);
    const keepA = await owner("山田太郎");
    const extraA = await owner("前の人");
    await link(pa, keepA, { isPrimary: true });
    await link(pa, extraA);
    await registry(pa, u, [{ name: "山田太郎" }]);
    await checkPropertyRegistryOwners(pa);
    const beforeA = await row(pa);
    const removedA = await autoRemoveSystemOnlyOwners(pa);
    const afterA = await row(pa);
    const logsA = await prisma.changeLog.findMany({
      where: { propertyId: pa, fieldName: "_unlinked_from_property" },
      select: { oldValue: true, source: true },
    });
    check(
      "17a 余分な人を自動で外し、比べ直して同じ・履歴は自動・所有者の行は残る",
      beforeA?.result === "mismatch" &&
        removedA === 1 &&
        JSON.stringify(await linkedNames(pa)) === JSON.stringify(["山田太郎"]) &&
        afterA?.result === "same" &&
        logsA.length === 1 && logsA[0].oldValue === extraA && logsA[0].source === "auto" &&
        (await prisma.owner.count({ where: { id: extraA } })) === 1,
      { beforeA, removedA, afterA, logsA },
    );

    // 17b 外す人に物件のメモがある → 外さない・印を付けて二度と試さない
    const pb = await property(u);
    const keepB = await owner("佐藤一郎");
    const extraB = await owner("メモの人");
    await link(pb, keepB);
    await link(pb, extraB, { note: "大事なメモ" });
    await registry(pb, u, [{ name: "佐藤一郎" }]);
    await checkPropertyRegistryOwners(pb);
    const removedB = await autoRemoveSystemOnlyOwners(pb);
    const rowB = await row(pb);
    check(
      "17b 外す人にメモがあれば外さず、試し終えた印を付ける",
      removedB === 0 && (await linkedNames(pb)).length === 2 && !!rowB?.diffKind?.split(",").includes("autorm") &&
        rowB?.result === "mismatch",
      { removedB, rowB },
    );
    check("17b' 印があれば次は試さない", (await autoRemoveSystemOnlyOwners(pb)) === 0);

    // 17c 謄本を添付した人に権限が無い → 外さない・印
    const noPerm = await user();
    NO_PERMS.add(noPerm);
    const pc = await property(noPerm);
    const keepC = await owner("鈴木次郎");
    const extraC = await owner("余分な人");
    await link(pc, keepC);
    await link(pc, extraC);
    await registry(pc, noPerm, [{ name: "鈴木次郎" }]);
    await checkPropertyRegistryOwners(pc);
    const removedC = await autoRemoveSystemOnlyOwners(pc);
    check(
      "17c 添付した人に権限が無ければ外さない",
      removedC === 0 && (await linkedNames(pc)).length === 2 && !!(await row(pc))?.diffKind?.includes("autorm"),
    );

    // 17d 人数が同じで別の人が混ざる形は対象外
    const pd = await property(u);
    const sysD = await owner("高橋三郎");
    const extraD = await owner("別の人");
    await link(pd, sysD);
    await link(pd, extraD);
    await registry(pd, u, [{ name: "高橋三郎" }, { name: "謄本だけの人" }]);
    await checkPropertyRegistryOwners(pd);
    check(
      "17d 人数が同じで別の人が混ざる形は外さない",
      (await autoRemoveSystemOnlyOwners(pd)) === 0 && (await linkedNames(pd)).length === 2,
    );

    // 17e 前に比べ終えて判断待ちの物件を、比べる回のついでに外す
    const pe = await property(u);
    const keepE = await owner("伊藤四郎");
    const extraE = await owner("昔の人");
    await link(pe, keepE);
    await link(pe, extraE);
    await registry(pe, u, [{ name: "伊藤四郎" }]);
    await checkPropertyRegistryOwners(pe);
    const pending = await autoRemovePendingCandidates(10);
    check(
      "17e 判断待ちの物件を少しずつ外す(外した物件と人数を返す)",
      pending.properties >= 1 && JSON.stringify(await linkedNames(pe)) === JSON.stringify(["伊藤四郎"]) &&
        (await row(pe))?.result === "same",
      { pending },
    );

    // 17f 「このままでよい」を選んだ物件は外さない
    const pf = await property(u);
    const keepF = await owner("渡辺五郎");
    const extraF = await owner("残す人");
    await link(pf, keepF);
    await link(pf, extraF);
    const attF = await registry(pf, u, [{ name: "渡辺五郎" }]);
    await checkPropertyRegistryOwners(pf);
    await keepRegistryOwners({ session: { id: u, role: "admin" }, propertyId: pf, expectedAttachmentId: attF, restoreDm: false });
    check(
      "17f このままでよいの物件は外さない",
      (await autoRemoveSystemOnlyOwners(pf)) === 0 && (await linkedNames(pf)).length === 2,
    );

    // 17i 謄本を読んでいる最中に別の人が所有者をつないだ → 外さない(比べ直し待ちにして後で比べる)
    const pi = await property(u);
    const keepI = await owner("中村六郎");
    const extraI = await owner("前の持ち主");
    await link(pi, keepI);
    await link(pi, extraI);
    const attI = await registry(pi, u, [{ name: "中村六郎" }]);
    await checkPropertyRegistryOwners(pi);
    const urlI = (await prisma.attachment.findUniqueOrThrow({ where: { id: attI }, select: { fileUrl: true } })).fileUrl;
    const lateI = await owner("今つないだ人");
    READ_HOOKS.set(urlI, async () => {
      await link(pi, lateI);
    });
    const removedI = await autoRemoveSystemOnlyOwners(pi);
    check(
      "17i 読んでいる最中に所有者がつながれたら外さない(今つないだ人も前の持ち主も残る・比べ直し待ち)",
      removedI === 0 && (await linkedNames(pi)).length === 3 && (await row(pi))?.stale === true,
      { removedI, names: await linkedNames(pi), row: await row(pi) },
    );

    // 17g 自動で外したあと、人が同じ人をつなぎ直した → 同じ謄本のあいだはもう外さない
    await link(pa, extraA);
    const rg = await runRegistryOwnerChecks(50);
    const rowG = await row(pa);
    check(
      "17g 人がつなぎ直した人は同じ謄本のあいだは外さない(違う・印つき・一覧に出る)",
      (await linkedNames(pa)).length === 2 && rowG?.result === "mismatch" &&
        !!rowG?.diffKind?.split(",").includes("autorm") && rowG?.stale === false,
      { rg, rowG },
    );
    // 同じ回で 17d の物件は、謄本だけの人を自動で足したあと、システムにだけ残った人を外す(足す→外すの順)
    check(
      "17h 別の人が混ざる物件は、足したあとに外して謄本と同じになる",
      JSON.stringify(await linkedNames(pd)) === JSON.stringify(["謄本だけの人", "高橋三郎"].sort()) &&
        (await row(pd))?.result === "same",
      { pd: await linkedNames(pd), rg },
    );
  }

  // ---- 18. 「読めない」で終わった物件は、数日たったら比べ直す(2026-11-24・一時的な失敗で残り続けない) ----
  await reset();
  {
    const u = await user();
    const p = await property(u);
    await link(p, await owner("山田太郎"));
    await registry(p, u, "表のない文字だけ");
    const r1 = await runRegistryOwnerChecks(50);
    check("18a まず読めない", r1.counts.unreadable === 1 && (await row(p))?.result === "unreadable", r1);
    // 謄本はそのまま、今は読めるようになった(一時的な失敗だった)
    const url = (await prisma.attachment.findFirstOrThrow({ where: { propertyId: p }, select: { fileUrl: true } })).fileUrl;
    TEXTS.set(url, registryText([{ name: "山田太郎" }]));
    const r2 = await runRegistryOwnerChecks(50);
    check("18b 比べたばかりの読めないは比べ直さない", r2.processed === 0, r2);
    const days = REGISTRY_OWNER_UNREADABLE_RETRY_DAYS;
    await prisma.$executeRawUnsafe(
      `UPDATE registry_owner_checks SET checked_at = (now() AT TIME ZONE 'UTC') - make_interval(days => $2::int, hours => 1) WHERE property_id = $1::uuid`,
      p, days,
    );
    const r3 = await runRegistryOwnerChecks(50);
    check("18c 日数がたった読めないは比べ直して、今度は同じ", r3.processed === 1 && (await row(p))?.result === "same", { r3, row: await row(p) });
    const r4 = await runRegistryOwnerChecks(50);
    check("18d 比べ直したあとは回らない", r4.processed === 0, r4);
    // 日数の手前(1時間前)ならまだ比べ直さない
    const q = await property(u);
    await link(q, await owner("鈴木一郎"));
    await registry(q, u, "表のない文字だけ");
    await runRegistryOwnerChecks(50);
    await prisma.$executeRawUnsafe(
      `UPDATE registry_owner_checks SET checked_at = (now() AT TIME ZONE 'UTC') - make_interval(days => $2::int) + interval '1 hour' WHERE property_id = $1::uuid`,
      q, days,
    );
    const r5 = await runRegistryOwnerChecks(50);
    check("18e 日数の手前の読めないは比べ直さない", r5.processed === 0, r5);
  }

  // ---- 19. 全部事項(2026-12-31): 下線(抹消)を除いた今の名義人と比べる・自動で足さない外さない・反映・直す ----
  await reset();
  {
    const u = await user();
    const tokens = async (p: string) => ((await row(p))?.diffKind ?? "").split(",");
    // a) システムには前の所有者だけ → 「違う」。自動では足さない・外さない(印だけ付く)
    const p = await property(u, "hold");
    const oldId = await owner("甲野一郎");
    await link(p, oldId);
    const a = await fullRegistry(p, u, FULL_DOC);
    const r = await runRegistryOwnerChecks(50);
    const rowA = await row(p);
    check("19a 全部事項だけの物件も比べる(違う)", r.processed === 1 && r.counts.mismatch === 1 && rowA?.attachmentId === a, { r, rowA });
    const tk = await tokens(p);
    check("19b 自動で足す・外す・登記上の記載の印が付く(=自動の処理に回らない)", ["autoadd", "autorm", "entries"].every((t) => tk.includes(t)), tk);
    check("19c 自動では足さない・外さない", JSON.stringify(await linkedNames(p)) === JSON.stringify(["甲野一郎"]), await linkedNames(p));
    check("19d 自動で外す候補にも回らない", (await autoRemoveSystemOnlyOwners(p)) === 0 && (await autoRemovePendingCandidates(10)).people === 0);
    check("19e 登記上の記載(所有者事項の行)は記録しない", (await prisma.propertyOwnerRegistryEntry.count({ where: { propertyOwner: { propertyId: p } } })) === 0);
    const again = await runRegistryOwnerChecks(50);
    check("19f 2回目は0件", again.processed === 0, again);
    check("19g DM は保留のまま", (await prisma.property.findUniqueOrThrow({ where: { id: p } })).dmStatus === "hold");

    // b) 謄本の名義に直す: 前の所有者を外し、今の名義人だけを足す(抹消された登記の人・古い氏名は足さない)
    const out = await replaceRegistryOwnersOnProperty({
      session: { id: u, role: "admin" },
      perms: PERMS,
      propertyId: p,
      expectedAttachmentId: a,
      expectedLinkedOwnerIds: [oldId],
      expectedRemoveOwnerIds: [oldId],
      beforeCommit: async (tx, names, rows) => {
        await recordCheckAfterReplace(tx, p, a, names, rows);
      },
    });
    const afterB = await row(p);
    check("19h 外した1名・足した1名", out.removed === 1 && out.added === 1, out);
    check("19i 物件の所有者は今の名義人だけ", JSON.stringify(await linkedNames(p)) === JSON.stringify(["丙山二郎"]), await linkedNames(p));
    check("19j 比べ直した結果は同じ・印なし", afterB?.result === "same" && afterB?.stale === false, afterB);
    check("19k 直したあとも登記上の記載は記録しない", (await prisma.propertyOwnerRegistryEntry.count({ where: { propertyOwner: { propertyId: p } } })) === 0);
    const added = await prisma.owner.findFirstOrThrow({ where: { name: "丙山二郎" }, select: { address: true } });
    check("19l 足した人の住所は今の名義の住所", (added.address ?? "").includes("目黒区架空"), added);

    // c) 所有者が空の物件へ反映: 今の名義人だけが入る
    const e = await property(u);
    const ae = await fullRegistry(e, u, FULL_DOC);
    const applied = await applyRegistryOwnersToProperty({ session: { id: u, role: "admin" }, perms: PERMS, propertyId: e, expectedAttachmentId: ae });
    check("19m 反映で入るのは今の名義人だけ", JSON.stringify(await linkedNames(e)) === JSON.stringify(["丙山二郎"]), { names: await linkedNames(e), parsed: applied.parsedOwners });
    check("19n 抹消された登記の人・前の所有者・古い氏名の人は作らない", (await prisma.owner.count({ where: { name: { in: ["架空不動産株式会社", "乙川二郎"] } } })) === 0);

    // d) 新しいほうの謄本を読む: 古い所有者事項より新しい全部事項
    const n = await property(u);
    await link(n, await owner("山田太郎"));
    await registry(n, u, [{ name: "山田太郎" }]);
    await checkPropertyRegistryOwners(n);
    check("19o 所有者事項だけなら同じ", (await row(n))?.result === "same");
    const an = await fullRegistry(n, u, FULL_DOC);
    check("19p 全部事項を足すと比べ直しの印", (await row(n))?.stale === true);
    await checkPropertyRegistryOwners(n);
    const rowN = await row(n);
    check("19q 新しい全部事項と比べて違う", rowN?.result === "mismatch" && rowN?.attachmentId === an, rowN);

    // e) 判定できない全部事項は「読めない」: 権利部の無い本文・下線を読めない・30ページ超
    const x1 = await property(u);
    await link(x1, await owner("山田太郎"));
    await fullRegistry(x1, u, FULL_DOC, "権利の表のない文字だけ");
    const x2 = await property(u);
    await link(x2, await owner("山田太郎"));
    await fullRegistry(x2, u, PAGE_LIMIT);
    await checkPropertyRegistryOwners(x1);
    await checkPropertyRegistryOwners(x2);
    check("19r 権利部の無い本文は読めない", (await row(x1))?.result === "unreadable", await row(x1));
    check("19s 30ページを超える全部事項は読めない(判定しない)", (await row(x2))?.result === "unreadable", await row(x2));
    let pageLimitMessage = "";
    try {
      const x3 = await property(u);
      const ax3 = await fullRegistry(x3, u, PAGE_LIMIT);
      await applyRegistryOwnersToProperty({ session: { id: u, role: "admin" }, perms: PERMS, propertyId: x3, expectedAttachmentId: ax3 });
    } catch (err) {
      pageLimitMessage = (err as Error).message;
    }
    check("19t 30ページ超の反映は理由つきで断る(所有者は入れない)", pageLimitMessage.includes("30ページ"), pageLimitMessage);

    // f) 判定できない全部事項を付けても、前の「違う・未判断」(=DM の保留の条件)は消えない
    const h = await property(u, "hold");
    await link(h, await owner("佐藤一郎"));
    await registry(h, u, [{ name: "鈴木一郎" }]);
    // 1物件だけを比べる(まとめての比べは、謄本にだけいる人を自動で足してしまうため)
    await checkPropertyRegistryOwners(h);
    check("19u まず所有者事項で違う", (await row(h))?.result === "mismatch" && (await row(h))?.decision === null);
    const ah = await fullRegistry(h, u, FULL_DOC, "権利の表のない文字だけ");
    check("19v 全部事項を足すと比べ直しの印", (await row(h))?.stale === true);
    const rh = await checkPropertyRegistryOwners(h);
    const rowH = await row(h);
    check(
      "19w 判定できなくても「違う・未判断」のまま(比べた謄本は新しい全部事項・印なし)",
      rh === "mismatch" && rowH?.result === "mismatch" && rowH?.decision === null && rowH?.stale === false && rowH?.attachmentId === ah,
      { rh, rowH },
    );
    const tkH = (rowH?.diffKind ?? "").split(",");
    check("19x 自動の処理には回さない印・違いの種類は残す", ["autoadd", "autorm", "entries"].every((t) => tkH.includes(t)) && tkH.length > 3, tkH);
    // (ほかの、まだ比べていない物件は回る。この物件が比べ直されないことを、比べた時刻で見る)
    await runRegistryOwnerChecks(50);
    check("19y もう比べ直しに回らない", (await row(h))?.checkedAt.getTime() === rowH?.checkedAt.getTime(), await row(h));
    check("19z 自動では足さない・外さない", JSON.stringify(await linkedNames(h)) === JSON.stringify(["佐藤一郎"]));
    const keptH = await keepRegistryOwners({ session: { id: u, role: "admin" }, propertyId: h, expectedAttachmentId: ah, restoreDm: false });
    check("19aa 人が「このままでよい」を選べる(新しい謄本で)", keptH.dmRestored === false && (await row(h))?.decision === "keep");
    // 全部事項の実体が無い・文字を抜き出せないときも、前の「違う・未判断」は消えない(@codex #926 P1)
    const m = await property(u, "hold");
    await link(m, await owner("佐藤一郎"));
    await registry(m, u, [{ name: "鈴木一郎" }]);
    await checkPropertyRegistryOwners(m);
    const am = await fullRegistry(m, u, FULL_DOC);
    TEXTS.delete((await prisma.attachment.findUniqueOrThrow({ where: { id: am }, select: { fileUrl: true } })).fileUrl);
    await checkPropertyRegistryOwners(m);
    const rowM = await row(m);
    check("19ac 実体の無い全部事項でも「違う・未判断」のまま", rowM?.result === "mismatch" && rowM?.decision === null && rowM?.stale === false && rowM?.attachmentId === am, rowM);
    const e2 = await property(u, "hold");
    await link(e2, await owner("佐藤一郎"));
    await registry(e2, u, [{ name: "鈴木一郎" }]);
    await checkPropertyRegistryOwners(e2);
    const ae2 = await fullRegistry(e2, u, FULL_DOC, "   ");
    await checkPropertyRegistryOwners(e2);
    const rowE2 = await row(e2);
    check("19ad 文字の無い全部事項でも「違う・未判断」のまま", rowE2?.result === "mismatch" && rowE2?.decision === null && rowE2?.attachmentId === ae2, rowE2);
    // 「このままでよい」を選んだあとの物件は、判定できない全部事項なら「読めない」(人の判断が済んでいる)
    const k = await property(u, "hold");
    await link(k, await owner("佐藤一郎"));
    const ak = await registry(k, u, [{ name: "鈴木一郎" }]);
    await checkPropertyRegistryOwners(k);
    await keepRegistryOwners({ session: { id: u, role: "admin" }, propertyId: k, expectedAttachmentId: ak, restoreDm: false });
    await fullRegistry(k, u, PAGE_LIMIT);
    await checkPropertyRegistryOwners(k);
    check("19ab 判断済みの物件は読めないに変わる", (await row(k))?.result === "unreadable", await row(k));
  }
}

describe.skipIf(!process.env.PUSH_DB_TEST_URL)("謄本の名義の確認(本物の Postgres)", () => {
  it("すべての確認項目が通る", async () => {
    try {
      await main();
    } finally {
      await prisma.$disconnect();
    }
    expect(failures).toEqual([]);
  }, 600_000);
});
