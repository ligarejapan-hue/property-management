/**
 * 表題部の**地積・床面積**を、下線(抹消)を除いて読む(2027-01-01・3本目)。純関数。
 *
 * 文字だけの読み取り(registry-area.ts・registry-unit-floor-area.ts)は、地積更正・分筆・増築などで
 * 古い値と今の値が並ぶと「今の値を決められない」で読まない。謄本では古い値に下線が引かれるので、
 * PDF から下線を読めたとき(extract.ts)は、**下線の欄を空にした文字**を同じ読み取りに渡して今の値を採る。
 *
 * ⚠迷ったら読まない:
 *   - 欄の一部だけに下線がある(読み取りのずれ)→ その欄に印(◆)を付ける=数字として読めなくなり、読まない
 *   - 下線を消しても消さなくても同じ値になる(=下線が効いていない)→ 採らない
 *     (増築で階が増えただけ、に見えて古い行が残っているかもしれない。下線を読めていない PDF もここで落ちる)
 *   - 下線を消したあとも値が2つ以上ある・同じ階が2回出る → 元の読み取りが読まない
 * ⚠本文・数字をログに出さない(ここは何も記録しない)。
 */
import { parseBuildingFloorArea, parseLandArea, type RegistryAreas } from "@/lib/registry-area";
import { parseUnitFloorArea } from "@/lib/registry-unit-floor-area";
import type { StrikeLine } from "./lines";

/** 欄の一部だけに下線があるときに付ける印(面積の読み取りは、この印のある欄を読まない)。 */
export const PARTLY_STRUCK_MARK = "◆";
const RULE = /[│┃|｜]/;

/**
 * 下線つきの行から、**下線(抹消)の欄を空にした文字**を作る。罫線はそのまま(列で読むため)。
 * 欄(罫線と罫線のあいだ)ごとに: 全部に下線=空にする / 下線なし=そのまま / 一部だけ=下線の字を空にして印を付ける。
 */
export function visibleRegistryText(lines: readonly StrikeLine[]): string {
  return lines
    .map((line) => {
      const chars = Array.from(line.text);
      const out: string[] = [];
      let from = 0;
      const flush = (to: number) => {
        let struck = 0;
        let clear = 0;
        for (let i = from; i < to; i++) {
          if (chars[i].trim() === "") continue;
          if (line.struck[i]) struck++;
          else clear++;
        }
        for (let i = from; i < to; i++) out.push(line.struck[i] && chars[i].trim() !== "" ? " " : chars[i]);
        if (struck > 0 && clear > 0) out.push(PARTLY_STRUCK_MARK);
        from = to;
      };
      chars.forEach((ch, i) => {
        if (!RULE.test(ch)) return;
        flush(i);
        out.push(ch);
        from = i + 1;
      });
      flush(chars.length);
      return out.join("");
    })
    .join("\n");
}

/**
 * 下線つきの行から、下線を除いた地積・床面積を読む。**下線を除いたことで初めて決まった値だけ**を返す
 * (下線が無くても同じ値になるものは null=文字だけの読み取りの結果に任せる)。
 */
export function registryAreasFromStrikeLines(lines: readonly StrikeLine[]): RegistryAreas {
  const all = lines.map((l) => l.text).join("\n");
  const visible = visibleRegistryText(lines);
  const pick = (read: (text: string) => { value: string | null }): string | null => {
    const v = read(visible).value;
    if (v === null) return null;
    return read(all).value === v ? null : v;
  };
  return {
    unitFloorArea: pick((t) => parseUnitFloorArea(t, { struckRemoved: true })),
    landArea: pick((t) => parseLandArea(t)),
    buildingFloorArea: pick((t) => parseBuildingFloorArea(t, { struckRemoved: true })),
  };
}
