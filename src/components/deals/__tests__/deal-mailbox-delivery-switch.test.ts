import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/** 集合ポスト・宅配ボックスの欄はスイッチ(2026-12-15 発注者)。画面の決まりを読み取りで固定する。 */
const mailbox = readFileSync("src/components/deals/deal-mailbox-panel.tsx", "utf8");
const delivery = readFileSync("src/components/deals/deal-delivery-box-panel.tsx", "utf8");
const page = readFileSync("src/app/(dashboard)/deals/[id]/page.tsx", "utf8");

describe("集合ポストの欄(スイッチ)", () => {
  it("3つの選択をやめてスイッチにする", () => {
    expect(mailbox).toContain('<Switch checked={form.present}');
    expect(mailbox).not.toContain('type="radio"');
  });
  it("未確認は「有」で開く(none 以外は有)・開いただけでは保存できない", () => {
    expect(mailbox).toContain('present: m.status !== "none"');
    expect(mailbox).toContain("JSON.stringify(mailboxValueOf(form)) !== JSON.stringify(mailboxValueOf(formOf(saved)))");
  });
  it("「無」で保存したら番号・方法・確認済みを残さない", () => {
    expect(mailbox).toContain(': { status: "none", code: null, method: null, checked: false }');
  });
});

describe("宅配ボックスの欄", () => {
  it("鍵の欄のすぐ下に置く", () => {
    const keys = page.indexOf("<DealKeysPanel");
    const box = page.indexOf("<DealDeliveryBoxPanel");
    expect(keys).toBeGreaterThan(-1);
    expect(box).toBeGreaterThan(keys);
    expect(page.slice(keys + 1, box)).not.toMatch(/<Deal\w+Panel/);
  });
  it("「有」のときだけ解錠方法(複数行・200字まで)を出し、「無」で保存したら解錠方法を残さない", () => {
    expect(delivery).toContain("{form.present && (");
    expect(delivery).toContain("<textarea");
    expect(delivery).toContain("maxLength={DELIVERY_BOX_LIMITS.method}");
    expect(delivery).toContain(": { present: false, method: null }");
  });
  it("保存は集合ポストと同じ形(版の番号・同じエラー文)", () => {
    expect(delivery).toContain("dealsApi.update(deal.id, { version: deal.version, deliveryBox: valueOf(form) })");
    expect(delivery).toContain("ほかの人が先に更新しました。画面を読み込み直してから、もう一度入力してください。");
  });
  it("解錠方法を console に出さない", () => {
    expect(delivery).not.toMatch(/console\./);
    expect(mailbox).not.toMatch(/console\./);
  });
});
