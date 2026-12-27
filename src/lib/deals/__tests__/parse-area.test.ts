import { describe, expect, it } from "vitest";
import { parseArea } from "../money-forms";

describe("parseArea(部屋の広さ)", () => {
  it("小数2桁まで・全角・単位つきを読む。0・3桁・文字は読まない", () => {
    expect(["25.5", "２５．５０", "25.50㎡", "25m2", " 1,234.56 "].map(parseArea)).toEqual([25.5, 25.5, 25.5, 25, 1234.56]);
    expect(["", "0", "25.123", "-1", "約25", "25.5坪"].map(parseArea)).toEqual([null, null, null, null, null, null]);
  });
});
