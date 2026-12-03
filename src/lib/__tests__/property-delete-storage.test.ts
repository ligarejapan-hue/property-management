/**
 * source-assertion: DELETE /api/properties/[id] が
 * Property.delete (cascade で PropertyPhoto を消す) の前に同一 transaction 内で
 * fileUrl を捕捉し、transaction 成功後に各 PropertyPhoto の実体ファイルを
 * best-effort で削除し、失敗しても DB を rollback せず既存成功レスポンスを
 * 維持し、fileUrl / key を console / AuditLog に生値で残さないことを保証する。
 */
import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";

const routeSrc = fs.readFileSync(
  path.resolve(process.cwd(), "src/app/api/properties/[id]/route.ts"),
  "utf8",
);

describe("Property DELETE — storage cleanup (cascade)", () => {
  it("getStorage と extractStorageKeyFromUrl を import している", () => {
    expect(routeSrc).toMatch(/from\s+"@\/lib\/storage"/);
    expect(routeSrc).toMatch(/from\s+"@\/lib\/storage\/url-to-key"/);
    expect(routeSrc).toMatch(/extractStorageKeyFromUrl/);
    expect(routeSrc).toMatch(/getStorage/);
  });

  it("Property.delete を $transaction で囲み、同一 tx 内で propertyPhoto.findMany している", () => {
    // ネストブレースで非貪欲マッチが破綻するため、構造の存在と順序を index で確認する
    expect(routeSrc).toMatch(/await\s+prisma\.\$transaction\(async\s*\(tx\)\s*=>/);
    const findIdx = routeSrc.search(/tx\.propertyPhoto\.findMany\(/);
    const delIdx = routeSrc.search(/tx\.property\.delete\(/);
    expect(findIdx).toBeGreaterThan(0);
    expect(delIdx).toBeGreaterThan(findIdx);
    // 2026-12-03: この写真のサムネイルも一緒に消すため thumbnailUrl も読む。
    expect(routeSrc).toMatch(/select:\s*\{\s*fileUrl:\s*true,\s*thumbnailUrl:\s*true\s*\}/);
    expect(routeSrc).toMatch(/if \(ownThumbnailKey\(p\) !== null && p\.thumbnailUrl\) photoFileUrls\.push\(p\.thumbnailUrl\)/);
  });

  it("findMany が delete より先に走る順序", () => {
    const findIdx = routeSrc.search(/tx\.propertyPhoto\.findMany\(/);
    const delIdx = routeSrc.search(/tx\.property\.delete\(/);
    expect(findIdx).toBeGreaterThan(0);
    expect(delIdx).toBeGreaterThan(findIdx);
  });

  it("添付(Attachment)を同一 tx でゴミ箱入りさせてから Property を消す（総点検P3）", () => {
    // FK が SET NULL のため添付は cascade されない。ゴミ箱入り(isDeleted=true +
    // deletedAt)させないと、日次お掃除(isDeleted:true のみ対象)にも手動ゴミ箱
    // (property relation null → 403)にも乗らず、謄本PDF等が永久に残留する。
    const trashIdx = routeSrc.search(/tx\.attachment\.updateMany\(/);
    const delIdx = routeSrc.search(/tx\.property\.delete\(/);
    expect(trashIdx).toBeGreaterThan(0);
    expect(delIdx).toBeGreaterThan(trashIdx);
    // SET NULL 前の propertyId と弱参照 targetId の OR で冪等に拾う
    expect(routeSrc).toMatch(
      /OR:\s*\[\{\s*propertyId:\s*id\s*\},\s*\{\s*targetType:\s*"property",\s*targetId:\s*id\s*\}\]/,
    );
    // ゴミ箱済み行の 90 日時計をリセットしない + deletedAt を刻む
    const trashBlock =
      routeSrc.match(/tx\.attachment\.updateMany\(\{[\s\S]{0,500}?\}\);/)?.[0] ?? "";
    expect(trashBlock).toContain("isDeleted: false");
    expect(trashBlock).toContain("isDeleted: true");
    expect(trashBlock).toContain("deletedAt: new Date()");
    // 添付の storage 実体は即時削除しない(参照チェック持ちの purge job に委ねる)
    expect(routeSrc).not.toMatch(/attachment[\s\S]{0,200}?getStorage\(\)\.delete/);
  });

  it("transaction 成功後に storage.delete をループで呼ぶ", () => {
    const txCloseIdx = routeSrc.search(/\}\);\s*\n[\s\S]*?storageDeleteAttempted/);
    expect(txCloseIdx).toBeGreaterThan(0);
    expect(routeSrc).toMatch(/for\s*\(\s*const\s+fileUrl\s+of\s+photoFileUrls\s*\)/);
    expect(routeSrc).toMatch(/getStorage\(\)\.delete\(/);
  });

  it("storage.delete を try/catch で囲み、1 件失敗しても他は続ける", () => {
    const loopMatch = routeSrc.match(
      /for\s*\(\s*const\s+fileUrl[\s\S]*?\{[\s\S]*?try\s*\{[\s\S]*?getStorage\(\)\.delete\([\s\S]*?\}\s*catch[\s\S]*?\}\s*\}/,
    );
    expect(loopMatch).not.toBeNull();
  });

  it("storage.delete 失敗で DB delete を rollback しない (tx の外で呼ぶ)", () => {
    // $transaction 内で getStorage().delete を呼んでいない構造を、
    // tx 終了後に置かれた storageDeleteAttempted 宣言とのインデックス順で担保する。
    const txStart = routeSrc.search(/await\s+prisma\.\$transaction\(/);
    const storageAttemptedIdx = routeSrc.search(/let\s+storageDeleteAttempted/);
    const storageDeleteIdx = routeSrc.search(/getStorage\(\)\.delete\(/);
    expect(txStart).toBeGreaterThan(0);
    expect(storageAttemptedIdx).toBeGreaterThan(txStart);
    expect(storageDeleteIdx).toBeGreaterThan(storageAttemptedIdx);
  });

  it("失敗件数集計とアグリゲートログ", () => {
    expect(routeSrc).toMatch(/storageDeleteAttempted/);
    expect(routeSrc).toMatch(/storageDeleteFailed/);
    expect(routeSrc).toMatch(
      /console\.error\([\s\S]*?photo storage cleanup partial failure/,
    );
  });

  it("console.error に fileUrl / key 生値を埋め込まない", () => {
    const errMatches = routeSrc.match(/console\.error\([\s\S]*?\}\);/g) ?? [];
    expect(errMatches.length).toBeGreaterThan(0);
    for (const body of errMatches) {
      expect(body).not.toMatch(/fileUrl\s*:/);
      expect(body).not.toMatch(/storageKey/);
      expect(body).not.toMatch(/\bkey\s*:/);
    }
  });

  it("AuditLog detail に fileUrl / storageKey / photoFileUrls を入れない", () => {
    const detailMatch = routeSrc.match(
      /writeAuditLog\(\{[\s\S]*?action:\s*"delete"[\s\S]*?detail:\s*\{([\s\S]*?)\}/,
    );
    expect(detailMatch).not.toBeNull();
    const body = detailMatch![1];
    expect(body).not.toMatch(/fileUrl/);
    expect(body).not.toMatch(/storageKey/);
    expect(body).not.toMatch(/photoFileUrls/);
  });

  it("既存成功レスポンス (apiResponse with id+deleted) を維持", () => {
    expect(routeSrc).toMatch(/apiResponse\(\{\s*id,\s*deleted:\s*true\s*\}\)/);
  });

  it("extractStorageKeyFromUrl が null の場合は storage.delete を呼ばない (skip ガード)", () => {
    expect(routeSrc).toMatch(/if\s*\(key\s*==\s*null\)\s*continue/);
  });
});
