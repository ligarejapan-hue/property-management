/**
 * ドライブの見回り 1物件分(第2段b)。偽物のドライブと偽物の repo で、何をどこへ動かすかを確かめる。
 */
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { DriveApiError, FOLDER_MIME, type DriveItem } from "../client";
import type { SideContext } from "../sync-plan";
import { LinkedFolderMissingError, OutboundBackoff, syncOneLink, walkLinkedFolder, type DriveFiles, type LedgerRow, type LedgerWrite, type OutCandidate, type SyncRepo } from "../sync-link";

const md5 = (s: string) => createHash("md5").update(Buffer.from(s)).digest("hex");
const folder = (id: string, name: string): DriveItem => ({ id, name, mimeType: FOLDER_MIME, md5: null, size: null, modifiedTime: null, appSource: null });
const file = (id: string, name: string, content: string, extra: Partial<DriveItem> = {}): DriveItem => ({
  id,
  name,
  mimeType: "application/pdf",
  md5: md5(content),
  size: content.length,
  modifiedTime: "2026-10-24T00:00:00.000Z",
  appSource: null,
  ...extra,
});

function fakeDrive(tree: Record<string, DriveItem[]>, contents: Record<string, string> = {}, missing = new Set<string>()) {
  const log: string[] = [];
  let n = 0;
  const drive: DriveFiles = {
    async listChildren(id) {
      return tree[id] ?? [];
    },
    async download(id) {
      log.push(`download:${id}`);
      return Buffer.from(contents[id] ?? "x");
    },
    async createFolder(parent, name) {
      log.push(`mkdir:${parent}/${name}`);
      const id = `newdir${++n}`;
      tree[parent] = [...(tree[parent] ?? []), folder(id, name)];
      return id;
    },
    async uploadFile(a) {
      log.push(`upload:${a.parentId}/${a.name}:${a.appProperties.pmSource}`);
      return { id: `up${++n}`, md5: md5(a.body.toString()) };
    },
    async getFolder(id) {
      return missing.has(id) ? null : { trashed: false };
    },
    async trash(id) {
      log.push(`trash:${id}`);
    },
    async rename(id, name) {
      log.push(`rename:${id}:${name}`);
    },
  };
  return { drive, log };
}

function fakeRepo(init: { ledger?: LedgerRow[]; toCopy?: OutCandidate[]; copied?: OutCandidate[]; files?: Record<string, string>; side?: SideContext } = {}) {
  const writes: LedgerWrite[] = [];
  const log: string[] = [];
  const repo: SyncRepo = {
    async ledger() {
      return init.ledger ?? [];
    },
    async attachmentsForLink() {
      return { toCopy: init.toCopy ?? [], copied: init.copied ?? [] };
    },
    async readAttachment(url) {
      const c = init.files?.[url];
      return c === undefined ? null : Buffer.from(c);
    },
    async markCopied(attId, w) {
      writes.push(w);
      log.push(`mark:${attId}:${w.item.id}:${w.status}`);
      return true;
    },
    async markWithdrawn(id) {
      log.push(`withdrawn:${id}`);
    },
    async unlinkWithdrawnCopy(attachmentId, driveFileId) {
      log.push(`unlink:${attachmentId}:${driveFileId}`);
      return true;
    },
    async renameLedger(id, name) {
      log.push(`renameLedger:${id}:${name}`);
    },
    async record(w) {
      writes.push(w);
    },
    async linkExisting(attId, driveId) {
      log.push(`link:${attId}:${driveId}`);
      return true;
    },
    async importAttachment(_l, item, _b, stage, w) {
      writes.push({ ...w, attachmentId: `att-${item.id}` });
      log.push(`attach:${item.id}:${stage}`);
      return `att-${item.id}`;
    },
    async importInbox(_l, item, _b, w) {
      writes.push(w);
      log.push(`inbox:${item.id}`);
    },
    async importPhoto(_l, item, _b, w) {
      writes.push(w);
      log.push(`photo:${item.id}`);
    },
    async sideContext() {
      log.push("sideContext");
      return init.side ?? { resaleOpen: false, brokerageBuyer: false };
    },
  };
  return { repo, writes, log };
}

const LINK = { id: "L1", propertyId: "P1", folderId: "root1" };
const att = (id: string, extra: Partial<OutCandidate> = {}): OutCandidate => ({
  id,
  type: "general",
  docKind: "sales_contract",
  docStage: "contract",
  docTitle: `売買契約書_${id}.pdf`,
  fileName: "scan.pdf",
  fileUrl: `/uploads/${id}`,
  fileSize: 10,
  mimeType: "application/pdf",
  isDeleted: false,
  driveFileId: null,
  ...extra,
});

describe("walkLinkedFolder", () => {
  it("3階層まで・道(フォルダ名の並び)つき・直下のフォルダを返す", async () => {
    const { drive } = fakeDrive({
      root1: [folder("d1", "契約資料"), file("f0", "直下.pdf", "a")],
      d1: [folder("d2", "2024"), file("f1", "c.pdf", "b")],
      d2: [folder("d3", "x")],
      d3: [folder("d4", "y"), file("f3", "deep.pdf", "c")],
      d4: [file("f4", "too-deep.pdf", "d")],
    });
    const t = await walkLinkedFolder(drive, "root1");
    expect(t.direct.map((d) => d.id)).toEqual(["d1"]);
    expect(t.files.map((f) => [f.item.id, f.relPath])).toEqual([
      ["f0", []],
      ["f1", ["契約資料"]],
      ["f3", ["契約資料", "2024", "x"]],
    ]);
  });
});

describe("syncOneLink", () => {
  it("取り込み: 直下=受け取り箱・段階のフォルダ=添付(段階の補助)・写真=写真タブ", async () => {
    const { drive } = fakeDrive({
      root1: [folder("d1", "契約資料"), folder("d2", "写真"), file("f0", "直下.pdf", "a")],
      d1: [file("f1", "c.pdf", "b")],
      d2: [file("f2", "p.jpg", "c", { mimeType: "image/jpeg" })],
    });
    const { repo, writes, log } = fakeRepo();
    const r = await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual(["inbox:f0", "attach:f1:contract", "photo:f2"]);
    expect(r).toMatchObject({ inbox: 1, imported: 1, photos: 1, failed: 0 });
    expect(writes.map((w) => [w.item.id, w.direction, w.status, w.attachmentId ?? null])).toEqual([
      ["f0", "in", "inbox", null],
      ["f1", "in", "imported", "att-f1"],
      ["f2", "in", "photo", null],
    ]);
  });

  it("台帳にあるもの・アプリが置いた写しは取り込まない(往復しない)", async () => {
    const { drive, log: dlog } = fakeDrive({
      root1: [file("f0", "a.pdf", "a"), file("f1", "b.pdf", "b", { appSource: "app" })],
    });
    const ledger: LedgerRow[] = [
      { driveFileId: "f0", md5: md5("a"), direction: "in", status: "inbox", name: "a.pdf", attachmentId: null, modifiedTime: null },
    ];
    const { repo, writes, log } = fakeRepo({ ledger });
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual([]);
    expect(writes).toEqual([]);
    expect(dlog).toEqual([]);
  });

  it("同じ中身(md5)・形式外は台帳に残して取り込まない", async () => {
    const { drive } = fakeDrive({
      root1: [
        file("f0", "a.pdf", "same"),
        file("f1", "a-copy.pdf", "same"),
        file("g1", "doc", "z", { mimeType: "application/vnd.google-apps.document", md5: null, size: null }),
      ],
    });
    const { repo, writes, log } = fakeRepo();
    const r = await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual(["inbox:f0"]);
    expect(writes.map((w) => [w.item.id, w.status])).toEqual([
      ["f0", "inbox"],
      ["f1", "duplicate"],
      ["g1", "unsupported"],
    ]);
    expect(r.skipped).toBe(2);
  });

  it("失敗したものは、ドライブ側で更新されたときだけもう一度", async () => {
    const tree = { root1: [file("f0", "a.pdf", "a", { modifiedTime: "2026-10-24T00:00:00.000Z" })] };
    const failed: LedgerRow = { driveFileId: "f0", md5: md5("a"), direction: "in", status: "failed", name: "a.pdf", attachmentId: null, modifiedTime: new Date("2026-10-24T00:00:00.000Z") };
    const a = fakeRepo({ ledger: [failed] });
    await syncOneLink(fakeDrive(tree).drive, a.repo, LINK, { transfers: 20 });
    expect(a.log).toEqual([]);
    const b = fakeRepo({ ledger: [{ ...failed, modifiedTime: new Date("2026-10-23T00:00:00.000Z") }] });
    await syncOneLink(fakeDrive(tree).drive, b.repo, LINK, { transfers: 20 });
    expect(b.log).toEqual(["inbox:f0"]);
  });

  it("複製: 段階のフォルダ(既存の「契約資料」)へそろえた名前で・目印つき", async () => {
    const { drive, log } = fakeDrive({ root1: [folder("d1", "契約資料")] });
    const { repo, log: rlog } = fakeRepo({ toCopy: [att("a1")], files: { "/uploads/a1": "body1" } });
    const r = await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual(["upload:d1/売買契約書_a1.pdf:app"]);
    expect(rlog[0]).toMatch(/^mark:a1:up\d+:copied$/);
    expect(r.copied).toBe(1);
  });

  it("複製: 段階のフォルダが無ければ「④決済関係」のように作る(2件目は作ったものを使う)", async () => {
    const { drive, log } = fakeDrive({ root1: [] });
    const s = (id: string) => att(id, { docKind: "settlement_statement", docStage: "settlement", docTitle: `精算書_${id}.pdf` });
    const { repo } = fakeRepo({ toCopy: [s("a1"), s("a2")], files: { "/uploads/a1": "1", "/uploads/a2": "2" } });
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log.filter((l) => l.startsWith("mkdir"))).toEqual(["mkdir:root1/④決済関係"]);
    expect(log.filter((l) => l.startsWith("upload"))).toHaveLength(2);
  });

  it("★本人確認書類・反響資料は複製しない", async () => {
    const { drive, log } = fakeDrive({ root1: [] });
    const { repo } = fakeRepo({
      toCopy: [att("a1", { docKind: "identity_document", docStage: "identity" }), att("a2", { type: "referral" })],
      files: { "/uploads/a1": "1", "/uploads/a2": "2" },
    });
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual([]);
  });

  it("人が同じ中身を置いてあれば複製せず、そのファイルと結ぶだけ(取り込みもしない)", async () => {
    const { drive, log } = fakeDrive({ root1: [folder("d1", "契約資料")], d1: [file("f9", "人の名前.pdf", "body1")] });
    const { repo, log: rlog } = fakeRepo({ toCopy: [att("a1")], files: { "/uploads/a1": "body1" } });
    const r = await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual([]);
    expect(rlog).toEqual(["mark:a1:f9:matched"]);
    expect(r).toMatchObject({ matched: 1, imported: 0, copied: 0 });
  });

  it("写しの名前合わせ: アプリが置いた写し(copied)だけ・名前が変わったときだけ", async () => {
    const { drive, log } = fakeDrive({ root1: [] });
    const ledger: LedgerRow[] = [
      { driveFileId: "w1", md5: null, direction: "out", status: "copied", name: "旧.pdf", attachmentId: "a1", modifiedTime: null },
      { driveFileId: "w2", md5: null, direction: "out", status: "matched", name: "人の.pdf", attachmentId: "a2", modifiedTime: null },
      { driveFileId: "w3", md5: null, direction: "out", status: "copied", name: "売買契約書_a3.pdf", attachmentId: "a3", modifiedTime: null },
    ];
    const { repo, log: rlog } = fakeRepo({
      ledger,
      copied: [att("a1", { driveFileId: "w1" }), att("a2", { driveFileId: "w2" }), att("a3", { driveFileId: "w3" })],
    });
    const r = await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual(["rename:w1:売買契約書_a1.pdf"]);
    expect(rlog).toEqual(["renameLedger:w1:売買契約書_a1.pdf"]);
    expect(r.renamed).toBe(1);
  });

  it("読み書きの上限で止まる(残りは次の見回り)", async () => {
    const { drive } = fakeDrive({ root1: [file("f0", "a", "a"), file("f1", "b", "b"), file("f2", "c", "c")] });
    const { repo, log } = fakeRepo();
    const budget = { transfers: 2 };
    await syncOneLink(drive, repo, LINK, budget);
    expect(log).toEqual(["inbox:f0", "inbox:f1"]);
    expect(budget.transfers).toBe(0);
  });

  it("1件の失敗は台帳に failed(コードだけ)で続ける・認可切れ(401)は見回り全体を止める", async () => {
    const { drive } = fakeDrive({ root1: [file("f0", "a", "a"), file("f1", "b", "b")] });
    const { repo, writes } = fakeRepo();
    let first = true;
    repo.importInbox = async (_l, _i, _b, w) => {
      if (first) {
        first = false;
        throw new DriveApiError(500, "x");
      }
      writes.push(w);
    };
    const r = await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(writes.map((w) => [w.item.id, w.status, w.error ?? null])).toEqual([
      ["f0", "failed", "drive_500"],
      ["f1", "inbox", null],
    ]);
    expect(r.failed).toBe(1);

    const d2 = fakeDrive({ root1: [file("f0", "a", "a")] });
    d2.drive.download = async () => {
      throw new DriveApiError(401, "x");
    };
    await expect(syncOneLink(d2.drive, fakeRepo().repo, LINK, { transfers: 20 })).rejects.toMatchObject({ needsReconnect: true });
  });

  it("★取り込みの台帳は取り込みと一緒に渡す(取り込めたのに台帳が無い、を作らない)", async () => {
    const { drive } = fakeDrive({ root1: [folder("d1", "契約資料"), file("f0", "a.pdf", "a")], d1: [file("f1", "b.pdf", "b")] });
    const { repo, writes } = fakeRepo();
    let recorded = 0;
    repo.record = async () => {
      recorded++;
    };
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(recorded).toBe(0); // 成功の台帳は import の中で書く(別の record は呼ばない)
    expect(writes.map((w) => [w.item.id, w.status])).toEqual([
      ["f0", "inbox"],
      ["f1", "imported"],
    ]);
  });

  it("★前回置けたのに記録できなかった写し(目印=この添付)は、置き直さずに結ぶ", async () => {
    const orphan = file("w9", "売買契約書_a1.pdf", "body1", { appSource: "app", appAttachmentId: "a1" });
    const { drive, log } = fakeDrive({ root1: [folder("d1", "契約資料")], d1: [orphan] });
    const { repo, log: rlog } = fakeRepo({ toCopy: [att("a1")], files: { "/uploads/a1": "body1" } });
    const r = await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual([]);
    expect(rlog).toEqual(["mark:a1:w9:copied"]);
    expect(r.copied).toBe(1);
  });

  it("★ドライブから取り込んだ書類(受け取り箱から添付した)は、ドライブへ複製し直さない", async () => {
    const { drive, log } = fakeDrive({ root1: [file("f0", "人が置いた.pdf", "body1")] });
    const ledger: LedgerRow[] = [
      { driveFileId: "f0", md5: md5("body1"), direction: "in", status: "inbox", name: "人が置いた.pdf", attachmentId: null, modifiedTime: null },
    ];
    const { repo, log: rlog } = fakeRepo({ ledger, toCopy: [att("a1")], files: { "/uploads/a1": "body1" } });
    const r = await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual([]);
    expect(rlog).toEqual(["link:a1:f0"]);
    expect(r.matched).toBe(1);
  });

  it("★複製したあとで本人確認書類に直したものは、アプリが置いた写しだけゴミ箱へ(名前は合わせない)", async () => {
    const { drive, log } = fakeDrive({ root1: [] });
    const ledger: LedgerRow[] = [
      { driveFileId: "w1", md5: null, direction: "out", status: "copied", name: "旧.pdf", attachmentId: "a1", modifiedTime: null },
      { driveFileId: "w2", md5: null, direction: "out", status: "matched", name: "人の.pdf", attachmentId: "a2", modifiedTime: null },
    ];
    const idDoc = { docKind: "identity_document", docStage: "identity", docTitle: "本人確認書類_x.pdf" };
    const { repo, log: rlog } = fakeRepo({
      ledger,
      copied: [att("a1", { ...idDoc, driveFileId: "w1" }), att("a2", { ...idDoc, driveFileId: "w2" })],
    });
    const r = await syncOneLink(drive, repo, LINK, { transfers: 20 });
    // 人が置いたファイル(matched)は触らない
    expect(log).toEqual(["trash:w1"]);
    expect(rlog).toEqual(["withdrawn:w1"]);
    expect(r.withdrawn).toBe(1);
    expect(r.renamed).toBe(0);
  });

  it("★複製したあとで「謄本に移す」で謄本にしたものも、アプリが置いた写しだけゴミ箱へ(2026-12-14)", async () => {
    const { drive, log } = fakeDrive({ root1: [] });
    const ledger: LedgerRow[] = [
      { driveFileId: "w1", md5: null, direction: "out", status: "copied", name: "旧.pdf", attachmentId: "a1", modifiedTime: null },
      { driveFileId: "w2", md5: null, direction: "out", status: "matched", name: "人の.pdf", attachmentId: "a2", modifiedTime: null },
      { driveFileId: "w3", md5: null, direction: "in", status: "imported", name: "原本.pdf", attachmentId: "a3", modifiedTime: null },
    ];
    const reg = { type: "registry", docKind: null, docStage: null, docTitle: null };
    const { repo, log: rlog } = fakeRepo({
      ledger,
      copied: [
        att("a1", { ...reg, driveFileId: "w1" }),
        att("a2", { ...reg, driveFileId: "w2" }),
        att("a3", { ...reg, driveFileId: "w3" }),
      ],
    });
    const r = await syncOneLink(drive, repo, LINK, { transfers: 20 });
    // 人が置いたファイル(matched)・取り込んだ原本(in)は触らない・名前も合わせない
    expect(log).toEqual(["trash:w1"]);
    expect(rlog).toEqual(["withdrawn:w1"]);
    expect(r.withdrawn).toBe(1);
    expect(r.renamed).toBe(0);
  });

  it("★ゴミ箱へ入れた写しが、通常の添付に付いたまま(「通常に戻す」と行き違い)なら写しの id を外す・ほかは外さない(@codex #856)", async () => {
    const { drive, log } = fakeDrive({ root1: [] });
    const ledger: LedgerRow[] = [
      { driveFileId: "w1", md5: null, direction: "out", status: "withdrawn", name: "旧.pdf", attachmentId: "a1", modifiedTime: null },
      { driveFileId: "w2", md5: null, direction: "out", status: "withdrawn", name: "旧2.pdf", attachmentId: "a2", modifiedTime: null },
      { driveFileId: "w3", md5: null, direction: "out", status: "withdrawn", name: "旧3.pdf", attachmentId: "a3", modifiedTime: null },
    ];
    const { repo, log: rlog } = fakeRepo({
      ledger,
      copied: [
        att("a1", { driveFileId: "w1" }),
        // 謄本のまま・本人確認書類のままなら外さない(写さない決まりのまま)
        att("a2", { type: "registry", docKind: null, docStage: null, docTitle: null, driveFileId: "w2" }),
        att("a3", { docKind: "identity_document", docStage: "identity", docTitle: "本人確認書類_x.pdf", driveFileId: "w3" }),
      ],
    });
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual([]);
    expect(rlog).toEqual(["unlink:a1:w1"]);
  });

  it("★中に別の物件に紐づけたフォルダがあれば、そこは見ない(ほかの物件の書類を混ぜない)", async () => {
    const { drive } = fakeDrive({
      root1: [folder("other", "売却"), file("f0", "a.pdf", "a")],
      other: [file("f9", "別の物件の書類.pdf", "z")],
    });
    const { repo, log } = fakeRepo();
    await syncOneLink(drive, repo, { ...LINK, otherLinkedFolderIds: new Set(["other"]) }, { transfers: 20 });
    expect(log).toEqual(["inbox:f0"]);
  });

  it("★別の物件に紐づけた「契約資料」には複製しない(自分の段階のフォルダを作る・@codex #580 R2)", async () => {
    const { drive, log } = fakeDrive({ root1: [folder("other", "契約資料")] });
    const { repo } = fakeRepo({ toCopy: [att("a1")], files: { "/uploads/a1": "body1" } });
    await syncOneLink(drive, repo, { ...LINK, otherLinkedFolderIds: new Set(["other"]) }, { transfers: 20 });
    expect(log.filter((l) => l.startsWith("upload:other/"))).toEqual([]);
    expect(log.filter((l) => l.startsWith("mkdir"))).toEqual(["mkdir:root1/③契約関係"]);
  });

  it("★紐づけを外して付け直しても(台帳が消えても)、取り込み済み・複製済みの添付は二度扱わない(@codex #580 R3)", async () => {
    const { drive, log } = fakeDrive({
      root1: [folder("d1", "契約資料")],
      d1: [
        file("f1", "人が置いた.pdf", "human"),
        file("w1", "旧.pdf", "copy", { appSource: "app", appAttachmentId: "a2" }),
      ],
    });
    const idDoc = { docKind: "identity_document", docStage: "identity", docTitle: "本人確認書類_x.pdf" };
    const { repo, log: rlog } = fakeRepo({
      ledger: [], // 付け直しで台帳は空
      copied: [att("a1", { driveFileId: "f1" }), att("a2", { ...idDoc, driveFileId: "w1" })],
    });
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    // 取り込み直さない・アプリの写しは(本人確認に直っているので)ゴミ箱へ
    expect(rlog.filter((l) => l.startsWith("attach") || l.startsWith("inbox"))).toEqual([]);
    expect(log).toEqual(["trash:w1"]);
  });

  it("★紐づけを外して同じ物件に付け直しても、受け取り箱・写真タブへ取り込み済みのものは取り込み直さない(台帳は残る)", async () => {
    const { drive } = fakeDrive({
      root1: [folder("d2", "写真"), file("f0", "直下.pdf", "a")],
      d2: [file("f2", "p.jpg", "c", { mimeType: "image/jpeg" })],
    });
    const orphan = { folderLinkId: null, propertyId: "P1", attachmentId: null, modifiedTime: null };
    const { repo, log } = fakeRepo({
      ledger: [
        { driveFileId: "f0", md5: md5("a"), direction: "in", status: "inbox", name: "直下.pdf", ...orphan },
        { driveFileId: "f2", md5: md5("c"), direction: "in", status: "photo", name: "p.jpg", ...orphan },
      ],
    });
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual([]);
  });

  it("★別の物件に付け直したら、写真・添付は新しい物件へ取り込む(受け取り箱は物件に属さないので取り込み直さない)", async () => {
    const { drive } = fakeDrive({
      root1: [folder("d1", "契約資料"), folder("d2", "写真"), file("f0", "直下.pdf", "a")],
      d1: [file("f1", "c.pdf", "b")],
      d2: [file("f2", "p.jpg", "c", { mimeType: "image/jpeg" })],
    });
    const orphan = { folderLinkId: null, propertyId: "P-old", modifiedTime: null };
    const { repo, log, writes } = fakeRepo({
      ledger: [
        { driveFileId: "f0", md5: md5("a"), direction: "in", status: "inbox", name: "直下.pdf", attachmentId: null, ...orphan },
        { driveFileId: "f1", md5: md5("b"), direction: "in", status: "imported", name: "c.pdf", attachmentId: "old-att", ...orphan },
        { driveFileId: "f2", md5: md5("c"), direction: "in", status: "photo", name: "p.jpg", attachmentId: null, ...orphan },
      ],
    });
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual(["attach:f1:contract", "photo:f2"]);
    // 台帳はいまの紐づけ・物件で書き直す
    expect(writes.map((w) => [w.item.id, w.linkId, w.propertyId])).toEqual([
      ["f1", "L1", "P1"],
      ["f2", "L1", "P1"],
    ]);
  });

  it("★ほかの(今も紐づいている)物件の行は、これまでどおり扱い済み", async () => {
    const { drive } = fakeDrive({ root1: [folder("d2", "写真")], d2: [file("f2", "p.jpg", "c", { mimeType: "image/jpeg" })] });
    const { repo, log } = fakeRepo({
      ledger: [{ driveFileId: "f2", md5: md5("c"), direction: "in", status: "photo", name: "p.jpg", attachmentId: null, modifiedTime: null, folderLinkId: "L2", propertyId: "P2" }],
    });
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual([]);
  });

  it("台帳に書く行には、いまの物件も入れる(紐づけを外したあとの見分けに使う)", async () => {
    const { drive } = fakeDrive({ root1: [file("f0", "直下.pdf", "a")] });
    const { repo, writes } = fakeRepo();
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(writes[0]).toMatchObject({ linkId: "L1", propertyId: "P1" });
  });

  it("★失敗し続ける複製が上限を使い切っても、次の見回りではあとの書類と取り込みに番が回る(@codex #580 R4)", async () => {
    let t = 0;
    const backoff = new OutboundBackoff(() => t);
    const tree = { root1: [folder("d1", "契約資料"), file("f0", "in.pdf", "in")] };
    const bad = [att("b1"), att("b2")]; // 保存場所に中身が無い
    const good = att("g1");
    const mk = () => fakeRepo({ toCopy: [...bad, good], files: { "/uploads/g1": "good" } });
    // 1回目: 上限2で失敗2件が使い切る
    const first = mk();
    const r1 = await syncOneLink(fakeDrive(structuredClone(tree)).drive, first.repo, LINK, { transfers: 2 }, { backoff });
    expect(r1.failed).toBe(2);
    expect(first.log).toEqual([]);
    // 2回目(5分後): 失敗した2件は待たせ、良い書類と取り込みが進む
    t += 5 * 60_000;
    const second = mk();
    const d2 = fakeDrive(structuredClone(tree));
    await syncOneLink(d2.drive, second.repo, LINK, { transfers: 2 }, { backoff });
    expect(d2.log.filter((l) => l.startsWith("upload"))).toEqual(["upload:d1/売買契約書_g1.pdf:app"]);
    expect(second.log).toContain("inbox:f0");
    // 待ち時間が過ぎればもう一度試す
    t += 31 * 60_000;
    expect(backoff.isDeferred("b1")).toBe(false);
  });

  it("★持ち主が別のアカウントのフォルダ(共有されただけ)には複製しない・取り込みはする", async () => {
    const { drive, log } = fakeDrive({ root1: [file("f0", "a.pdf", "a")] });
    drive.getFolder = async () => ({ trashed: false, ownedByMe: false });
    const { repo, log: rlog } = fakeRepo({ toCopy: [att("a1")], files: { "/uploads/a1": "body1" } });
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log.filter((l) => l.startsWith("upload") || l.startsWith("mkdir"))).toEqual([]);
    expect(rlog).toEqual(["inbox:f0"]);
  });

  it("★台帳は、いま見えるファイルの id も渡して引く(ほかの物件で扱い済みのものを二度取り込まない)", async () => {
    const { drive } = fakeDrive({ root1: [file("f0", "a.pdf", "a")] });
    const { repo, log } = fakeRepo();
    let asked: string[] = [];
    repo.ledger = async (_l, ids) => {
      asked = ids;
      return [{ driveFileId: "f0", md5: md5("a"), direction: "in", status: "imported", name: "a.pdf", attachmentId: "x", modifiedTime: null }];
    };
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(asked).toEqual(["f0"]);
    expect(log).toEqual([]);
  });

  it("★紐づけたフォルダが消された・ゴミ箱なら、何もせずに知らせる(空のフォルダとして扱わない)", async () => {
    const { drive, log } = fakeDrive({ root1: [] }, {}, new Set(["root1"]));
    const { repo, log: rlog } = fakeRepo({ toCopy: [att("a1")], files: { "/uploads/a1": "1" } });
    await expect(syncOneLink(drive, repo, LINK, { transfers: 20 })).rejects.toBeInstanceOf(LinkedFolderMissingError);
    expect(log).toEqual([]);
    expect(rlog).toEqual([]);
  });

  it("★物件フォルダの中の「仕入/販売」の中は、物件フォルダの直下と同じに取り込む(2026-11-21)", async () => {
    const { drive } = fakeDrive({
      root1: [folder("s1", "仕入"), folder("s2", "販売")],
      s1: [folder("c1", "仕入契約"), file("f1", "直下.pdf", "a")],
      s2: [folder("c2", "売却決済"), folder("p2", "写真")],
      c1: [file("f2", "契約書.pdf", "b")],
      c2: [file("f3", "決済.pdf", "c")],
      p2: [file("f4", "外観.jpg", "d", { mimeType: "image/jpeg" })],
    });
    const { repo, log } = fakeRepo();
    await syncOneLink(drive, repo, LINK, { transfers: 20 });
    expect(log).toEqual(["inbox:f1", "attach:f2:contract", "attach:f3:settlement", "photo:f4"]);
  });

  it("★「仕入/販売」の中も3階層まで見る(側のフォルダは階層に数えない)", async () => {
    const { drive } = fakeDrive({
      root1: [folder("s1", "販売")],
      s1: [folder("d1", "売却契約")],
      d1: [folder("d2", "2024")],
      d2: [folder("d3", "x")],
      d3: [file("f3", "deep.pdf", "c"), folder("d4", "y")],
      d4: [file("f4", "too-deep.pdf", "d")],
    });
    const t = await walkLinkedFolder(drive, "root1");
    expect(t.files.map((f) => [f.item.id, f.relPath])).toEqual([["f3", ["販売", "売却契約", "2024", "x"]]]);
  });

  it("★複製: 「仕入/販売」が両方あれば、仕入の途中なら仕入の段階のフォルダへ・そのあとは販売へ", async () => {
    const tree = () => ({
      root1: [folder("s1", "仕入"), folder("s2", "販売")],
      s1: [folder("c1", "仕入契約")],
      s2: [folder("c2", "売却契約")],
    });
    const a = fakeDrive(tree());
    const r1 = fakeRepo({ toCopy: [att("A1")], files: { "/uploads/A1": "pdf-A1" }, side: { resaleOpen: true, brokerageBuyer: false } });
    await syncOneLink(a.drive, r1.repo, LINK, { transfers: 20 });
    expect(a.log).toEqual(["upload:c1/売買契約書_A1.pdf:app"]);

    const b = fakeDrive(tree());
    const r2 = fakeRepo({ toCopy: [att("A1")], files: { "/uploads/A1": "pdf-A1" }, side: { resaleOpen: false, brokerageBuyer: false } });
    await syncOneLink(b.drive, r2.repo, LINK, { transfers: 20 });
    expect(b.log).toEqual(["upload:c2/売買契約書_A1.pdf:app"]);
  });

  it("★複製: 側のフォルダが片方だけならそこへ(取引は見ない)・段階のフォルダが無ければその中に作る", async () => {
    const { drive, log } = fakeDrive({ root1: [folder("s1", "売却")], s1: [] });
    const r = fakeRepo({ toCopy: [att("A1")], files: { "/uploads/A1": "pdf-A1" } });
    await syncOneLink(drive, r.repo, LINK, { transfers: 20 });
    expect(log).toEqual(["mkdir:s1/③契約関係", "upload:newdir1/売買契約書_A1.pdf:app"]);
    expect(r.log).not.toContain("sideContext");
  });

  it("★複製: 「購入/売却」が両方あれば、仲介の買主側なら購入・それ以外は売却", async () => {
    const tree = () => ({ root1: [folder("b1", "購入"), folder("s1", "売却")], b1: [folder("c1", "購入契約")], s1: [folder("c2", "売却契約")] });
    const a = fakeDrive(tree());
    await syncOneLink(a.drive, fakeRepo({ toCopy: [att("A1")], files: { "/uploads/A1": "x1" }, side: { resaleOpen: false, brokerageBuyer: true } }).repo, LINK, { transfers: 20 });
    expect(a.log).toEqual(["upload:c1/売買契約書_A1.pdf:app"]);
    const b = fakeDrive(tree());
    await syncOneLink(b.drive, fakeRepo({ toCopy: [att("A1")], files: { "/uploads/A1": "x1" } }).repo, LINK, { transfers: 20 });
    expect(b.log).toEqual(["upload:c2/売買契約書_A1.pdf:app"]);
  });
});
