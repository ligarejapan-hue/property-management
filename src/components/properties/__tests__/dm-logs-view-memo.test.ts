import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * 送付履歴の「メモ」列に反響のメモ(reactionNote)も出す(2026-12-13 発注者決定)。
 *  - QRコードからの配信停止申込などの反響メモが、反響バッジの吹き出しにしか出ず見落とされていた。
 *  - 送付時のメモ(note)と反響のメモを " / " でつなぐ。どちらも空なら従来どおり "-"。
 *  - 値は API がマスク済みで返したものをそのまま使う(画面で外さない)。
 *  - 「記録」の入力欄は従来どおり空で開く(マスク値で実メモを潰さない #366 R2)。
 */

vi.mock("next-auth/react", () => ({ useSession: () => ({ data: null }) }));
vi.mock("@/components/screen-protection/screen-protection-provider", () => ({
  useScreenProtection: () => ({}),
}));
vi.mock("@/lib/api-client", () => ({
  USE_MOCK: false,
  createPropertyDmLog: vi.fn(),
  deletePropertyDmLog: vi.fn(),
  updatePropertyDmLogReaction: vi.fn(),
}));

import { dmLogMemoText } from "@/components/properties/dm-logs-view";

const dir = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(dir, "..", "dm-logs-view.tsx"), "utf8").replace(/\r\n/g, "\n");

describe("dmLogMemoText: メモ列の文", () => {
  it("反響のメモだけでも出す", () => {
    expect(
      dmLogMemoText({ note: null, reactionNote: "QRコードからの配信停止申込" }),
    ).toBe("QRコードからの配信停止申込");
  });

  it("送付時のメモと反響のメモを「 / 」でつなぐ(送付時のメモが先)", () => {
    expect(
      dmLogMemoText({ note: "テスト用の送付メモ", reactionNote: "QRコードからの配信停止申込" }),
    ).toBe("テスト用の送付メモ / QRコードからの配信停止申込");
  });

  it("送付時のメモだけなら従来どおりそのまま", () => {
    expect(dmLogMemoText({ note: "テスト用の送付メモ", reactionNote: null })).toBe(
      "テスト用の送付メモ",
    );
  });

  it("どちらも空(null・空文字・空白だけ)なら null(画面は「-」)", () => {
    expect(dmLogMemoText({ note: null, reactionNote: null })).toBeNull();
    expect(dmLogMemoText({ note: "", reactionNote: "  " })).toBeNull();
    expect(dmLogMemoText({ note: "  ", reactionNote: "テスト反響メモ" })).toBe("テスト反響メモ");
  });

  it("マスク済みの値はそのまま出す(画面で外さない)", () => {
    expect(dmLogMemoText({ note: "****", reactionNote: "****" })).toBe("**** / ****");
  });
});

describe("dm-logs-view: メモ列とその場の記録欄", () => {
  it("メモ列は dmLogMemoText を通し、空なら「-」", () => {
    expect(src).toMatch(
      /\{dmLogMemoText\(log\) \?\? <span className="text-gray-300 dark:text-gray-600">-<\/span>\}/,
    );
    // 送付時のメモだけを出す古い書き方に戻っていない
    expect(src).not.toMatch(/\{log\.note \?\? <span/);
  });

  it("「記録」の入力欄は空で開く(表示用のマスク値を初期値にしない)", () => {
    expect(src).toMatch(/const \[note, setNote\] = useState\(""\);/);
    expect(src).not.toMatch(/useState\(log\.reactionNote/);
    expect(src).not.toMatch(/useState\(dmLogMemoText/);
  });
});
