/**
 * 文字だけでは「変更の履歴があって今の値を決められない」地積・床面積を、PDF の下線を読んで決める入口
 * (2027-01-01・3本目)。決め方は title-areas.ts。
 *
 * - **履歴で読めなかった欄があるときだけ** PDF を読む(ふつうの謄本では何もしない=今までと同じ速さ・同じ結果)。
 * - 文字だけで読めた値は変えない。下線で決まった値は、履歴で読めなかった欄にだけ入れる。
 * - 下線の読み取りは別のスレッドで、時間・ページ(30)・量の上限つき(extract-worker.ts)。
 *   読めない・時間切れ・上限超えは、今までどおり「読まない」(投げない)。
 * ⚠本文・数字をログに出さない。
 */
import { isAreaHistorySkip, parseBuildingFloorArea, parseLandArea, type RegistryAreas } from "@/lib/registry-area";
import { parseUnitFloorArea } from "@/lib/registry-unit-floor-area";
import { extractStrikeLinesInWorker } from "./extract-worker";
import type { StrikeLine } from "./lines";
import { registryAreasFromStrikeLines } from "./title-areas";

/** 下線の読み取りを待つ時間の上限(添付・取込の応答を長く止めない)。 */
export const REGISTRY_AREA_UNDERLINE_TIMEOUT_MS = 10_000;

export async function registryAreasWithUnderline(input: {
  /** 謄本から抜き出した文字(areas を読んだのと同じもの)。 */
  text: string;
  /** 文字だけで読めた面積。 */
  areas: RegistryAreas;
  /** 謄本の PDF(無ければ何もしない=文字の貼り付け)。 */
  pdf: Buffer | null | undefined;
  timeoutMs?: number;
  /** テスト用(下線つきの行の読み方を差し替える)。 */
  readLines?: (pdf: Buffer, timeoutMs: number) => Promise<StrikeLine[]>;
}): Promise<RegistryAreas> {
  const { text, areas, pdf } = input;
  if (!pdf) return areas;
  const need = {
    unitFloorArea: areas.unitFloorArea === null && isAreaHistorySkip(parseUnitFloorArea(text)),
    landArea: areas.landArea === null && isAreaHistorySkip(parseLandArea(text)),
    buildingFloorArea: areas.buildingFloorArea === null && isAreaHistorySkip(parseBuildingFloorArea(text)),
  };
  if (!need.unitFloorArea && !need.landArea && !need.buildingFloorArea) return areas;
  let found: RegistryAreas;
  try {
    const read = input.readLines ?? extractStrikeLinesInWorker;
    found = registryAreasFromStrikeLines(await read(pdf, input.timeoutMs ?? REGISTRY_AREA_UNDERLINE_TIMEOUT_MS));
  } catch {
    // 読めない・時間切れ・ページや量の上限超え=今までどおり読まない(理由に中身が入りうるので記録しない)
    return areas;
  }
  return {
    unitFloorArea: need.unitFloorArea ? found.unitFloorArea : areas.unitFloorArea,
    landArea: need.landArea ? found.landArea : areas.landArea,
    buildingFloorArea: need.buildingFloorArea ? found.buildingFloorArea : areas.buildingFloorArea,
  };
}
