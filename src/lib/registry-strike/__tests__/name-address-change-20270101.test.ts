// @vitest-environment node
/**
 * 「登記名義人の住所・氏名の変更(更正)」の判定。前の正規表現と同じ結果で、長い文字でも時間がかからないこと。
 */
import { describe, it, expect } from "vitest";
import { isNameAddressChange } from "../analyze";

const OLD = /登記名義人.*(住所|氏名|名称|本店|商号).*(変更|更正)$/;

describe("登記名義人の住所・氏名の変更の判定", () => {
  const cases = [
    "1番登記名義人氏名変更", "2番登記名義人住所変更", "1番登記名義人住所、氏名変更", "3番登記名義人名称更正",
    "1番登記名義人本店変更", "1番登記名義人商号変更", "登記名義人氏名変更", "1番登記名義人表示変更",
    "氏名変更", "登記名義人氏名", "登記名義人変更", "氏名登記名義人変更", "1番登記名義人氏名変更の抹消",
    "所有権移転", "", "登記名義人氏名\n変更", "登記名義人登記名義人氏名変更", "登記名義人氏変更", "登記名義人氏名更正変更",
  ];
  it.each(cases)("前の正規表現と同じ結果: %s", (p) => {
    expect(isNameAddressChange(p)).toBe(OLD.test(p));
  });

  it("長い文字でもすぐ終わる(文字数の2乗にならない)", () => {
    const long = "登記名義人住所".repeat(200_000) + "抹消";
    const t = Date.now();
    expect(isNameAddressChange(long)).toBe(false);
    expect(isNameAddressChange("登記名義人" + "あ".repeat(1_000_000) + "氏名変更")).toBe(true);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
