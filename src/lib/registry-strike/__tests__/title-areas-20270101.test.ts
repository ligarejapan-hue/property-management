// @vitest-environment node
/**
 * 表題部の地積・床面積を、下線(抹消)を除いて読む(3本目)。
 * ⚠ 内容はすべて架空（テストの中で組み立てた文字と PDF）。【…】= 下線。
 */
import { describe, it, expect } from "vitest";
import { parseBuildingFloorArea, parseLandArea } from "@/lib/registry-area";
import { parseUnitFloorArea } from "@/lib/registry-unit-floor-area";
import { registryAreasFromStrikeLines, visibleRegistryText } from "../title-areas";
import { registryAreasWithUnderline } from "../read-title-areas";
import { extractStrikeLinesFromPdf, REGISTRY_STRIKE_MAX_PAGES } from "../extract";
import { marked } from "./helpers";
import { buildFixturePdf } from "./pdf-fixture";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const land = (rows: string[]) =>
  [
    "┃ 表 題 部 （土地の表示） │調製│余白 │不動産番号│０１０００００００００２┃",
    "┃所 在│世田谷区架空一丁目 │余白 ┃",
    "┃ ① 地 番 │②地 目 │ ③ 地 積 ㎡ │ 原因及びその日付〔登記の日付〕 ┃",
    ...rows,
    "┃ 権 利 部 （甲 区） （所 有 権 に 関 す る 事 項） ┃",
    "┃ １ │所有権移転│ │所有者 架空区 ９９：９９ 架空太郎 ┃",
  ].join("\n");

const house = (rows: string[]) =>
  [
    "┃ 表 題 部 （主である建物の表示） │調製│余白 │不動産番号│０１０００００００００３┃",
    "┃所 在│世田谷区架空一丁目 １番地１ │余白 ┃",
    "┃家屋番号 │１番１ │余白 ┃",
    "┃ ① 種 類 │ ② 構 造 │ ③ 床 面 積 ㎡ │ 原因及びその日付〔登記の日付〕 ┃",
    ...rows,
    "┃ 権 利 部 （甲 区） （所 有 権 に 関 す る 事 項） ┃",
    "┃ １ │所有権保存│ │所有者 架空区 ３階 ９９：９９ 架空太郎 ┃",
  ].join("\n");

const unit = (rows: string[]) =>
  [
    "┃ 表 題 部 （一棟の建物の表示） │調製│平成７年１１月２２日 │所在図番号│ ┃",
    "┃ ① 構 造 │ ② 床 面 積 ㎡ │ 原因及びその日付〔登記の日付〕 ┃",
    "┃鉄筋コンクリート造陸屋根５階建 │ １階 ５００：００│〔平成７年１１月２２日〕 ┃",
    "┃ 表 題 部 （専有部分の建物の表示） │不動産番号│０１００００００００００１┃",
    "┃家屋番号 │架空一丁目 １番１の３８ │ ┃",
    "┃ ① 種 類 │ ② 構 造 │ ③ 床 面 積 ㎡ │ 原因及びその日付〔登記の日付〕 ┃",
    ...rows,
    "┃ 表 題 部 （敷地権の表示） ┃",
    "┃ 権 利 部 （甲 区） （所 有 権 に 関 す る 事 項） ┃",
  ].join("\n");

const LAND_CORRECTED = land(["┃１番１ │宅地 │ 【１２０：５０】│余白 ┃", "┃余白 │余白 │ １１０：００│③錯誤 ┃"]);
const HOUSE_EXTENDED = house([
  "┃居宅 │【木造スレートぶき平家建】 │ 【５０：２５】│令和２年１月５日新築 ┃",
  "┃余白 │木造スレートぶき２階建 │ １階 ５５：００│②③令和５年３月１日増築 ┃",
  "┃ │ │ ２階 ３０：１０│ ┃",
]);
const UNIT_CHANGED = unit([
  "┃居宅 │鉄筋コンクリート造１階建 │ 【３階部分 ６３：５０】│平成７年１１月１日新築 ┃",
  "┃余白 │余白 │ ３階部分 ６４：１０│③令和２年１月５日変更 ┃",
]);
const strip = (s: string) => s.replace(/[【】]/g, "");

describe("下線(抹消)の欄を空にした文字", () => {
  it("全部に下線の欄は空・下線なしはそのまま・罫線は残る", () => {
    const v = visibleRegistryText(marked("┃１番１ │宅地 │ 【１２０：５０】│余白 ┃"));
    expect(v).not.toContain("１２０");
    expect(v).toContain("１番１");
    expect(v.split("│").length).toBe(4);
  });

  it("一部だけ下線の欄には印が付き、数字として読めなくなる", () => {
    const v = visibleRegistryText(marked("┃１番１ │宅地 │ 【１】２０：５０│余白 ┃"));
    expect(v).toContain("◆");
    expect(parseLandArea(land([v])).value).toBeNull();
  });
});

describe("下線を除いて地積・床面積を読む(純関数)", () => {
  it("★土地: 地積更正の古い値(下線)を除いて、今の地積を読む", () => {
    expect(parseLandArea(strip(LAND_CORRECTED)).skippedReason).toContain("履歴"); // 文字だけでは読まない
    expect(registryAreasFromStrikeLines(marked(LAND_CORRECTED)).landArea).toBe("110.00");
  });

  it("★建物: 増築の前の床面積(下線)を除いて、今の各階の合計を読む", () => {
    expect(parseBuildingFloorArea(strip(HOUSE_EXTENDED)).value).toBeNull();
    expect(registryAreasFromStrikeLines(marked(HOUSE_EXTENDED)).buildingFloorArea).toBe("85.10");
  });

  it("★区分: 変更の前の専有部分の床面積(下線)を除いて、今の値を読む(一棟の建物の面積は読まない)", () => {
    expect(parseUnitFloorArea(strip(UNIT_CHANGED)).value).toBeNull();
    expect(registryAreasFromStrikeLines(marked(UNIT_CHANGED)).unitFloorArea).toBe("64.10");
  });

  it("★下線が1つも無い(下線を読めていない)なら採らない", () => {
    const a = registryAreasFromStrikeLines(marked(strip(LAND_CORRECTED) + "\n" + strip(HOUSE_EXTENDED)));
    expect(a).toEqual({ unitFloorArea: null, landArea: null, buildingFloorArea: null });
    expect(registryAreasFromStrikeLines(marked(strip(UNIT_CHANGED))).unitFloorArea).toBeNull();
  });

  it("★変更の原因があるのに面積の欄に下線が無い(階が増えただけに見える)なら採らない", () => {
    const doc = house([
      "┃居宅 │【木造平家建】 │ １階 ５０：２５│令和２年１月５日新築 ┃",
      "┃余白 │木造２階建 │ ２階 ３０：１０│②③令和５年３月１日増築 ┃",
    ]);
    expect(registryAreasFromStrikeLines(marked(doc)).buildingFloorArea).toBeNull();
  });

  it("下線を除いても値が2つ残る・同じ階が2回残るなら読まない", () => {
    const l = land([
      "┃１番１ │宅地 │ 【１２０：５０】│余白 ┃",
      "┃余白 │余白 │ １１０：００│③錯誤 ┃",
      "┃余白 │余白 │ １０５：００│③１番２を分筆 ┃",
    ]);
    expect(registryAreasFromStrikeLines(marked(l)).landArea).toBeNull();
    const h = house([
      "┃居宅 │木造２階建 │ 【１階 ５０：００】│新築 ┃",
      "┃ │ │ １階 ５５：００│③増築 ┃",
      "┃ │ │ １階 ５８：００│③増築 ┃",
    ]);
    expect(registryAreasFromStrikeLines(marked(h)).buildingFloorArea).toBeNull();
  });

  it("面積の欄の一部だけに下線があるなら読まない(土地・建物・区分)", () => {
    const l = land(["┃１番１ │宅地 │ 【１２０：５０】│余白 ┃", "┃余白 │余白 │ 【１】１０：００│③錯誤 ┃"]);
    expect(registryAreasFromStrikeLines(marked(l)).landArea).toBeNull();
    const h = house(["┃居宅 │木造平家建 │ 【５０：２５】│新築 ┃", "┃余白 │余白 │ ５５：【００】│③増築 ┃"]);
    expect(registryAreasFromStrikeLines(marked(h)).buildingFloorArea).toBeNull();
    const u = unit(["┃居宅 │ │ 【３階部分 ６３：５０】│新築 ┃", "┃余白 │余白 │ ３階部分 【６】４：１０│③変更 ┃"]);
    expect(registryAreasFromStrikeLines(marked(u)).unitFloorArea).toBeNull();
  });

  it("今の値まで全部に下線(閉鎖など)なら読まない", () => {
    const l = land(["┃１番１ │宅地 │ 【１２０：５０】│余白 ┃", "┃余白 │余白 │ 【１１０：００】│③錯誤 ┃"]);
    expect(registryAreasFromStrikeLines(marked(l)).landArea).toBeNull();
  });

  it("履歴の無い謄本(文字だけで読める)では何も返さない=今までの結果に任せる", () => {
    const l = land(["┃１番１ │宅地 │ １２０：５０│余白 ┃"]);
    expect(registryAreasFromStrikeLines(marked(l)).landArea).toBeNull();
  });
});

describe("つなぎ込み(謄本PDF取込)", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/registry-pdf/process.ts"), "utf8").replace(/\r\n/g, "\n");

  it("所有者だけの反映(ownersOnly)では PDF の下線を読まない・面積は1回だけ決めて使い回す", () => {
    expect(src).toMatch(/const registryAreas = args\.ownersOnly\s*\n\s*\? registryAreasOf\(parsed\)\s*\n\s*: await registryAreasWithUnderline\(\{ text, areas: registryAreasOf\(parsed\), pdf: pdfBuffer \}\);/);
    // 面積はこの1か所で決めたものだけを使う(文字だけの結果を別の場所で取り直さない)
    expect(src.match(/registryAreasOf\(parsed\)/g)?.length).toBe(2);
  });

  it("下線を読む入口は、本文・数字を記録しない(console・AuditLog を呼ばない)", () => {
    for (const f of ["read-title-areas.ts", "title-areas.ts"]) {
      const s = readFileSync(join(process.cwd(), "src/lib/registry-strike", f), "utf8");
      expect(s).not.toMatch(/console\.|writeAuditLog/);
    }
  });
});

describe("PDF の下線を読んで面積を決める入口", { timeout: 60_000 }, () => {
  const NONE = { unitFloorArea: null, landArea: null, buildingFloorArea: null };

  it("★本物と同じ作りの PDF(図形の下線)から、今の地積を読む", async () => {
    const pdf = buildFixturePdf([LAND_CORRECTED]);
    const lines = await extractStrikeLinesFromPdf(pdf);
    expect(registryAreasFromStrikeLines(lines).landArea).toBe("110.00");
    const text = strip(LAND_CORRECTED);
    expect(await registryAreasWithUnderline({ text, areas: NONE, pdf })).toEqual({ ...NONE, landArea: "110.00" });
  });

  it("★建物・区分も PDF から読める", async () => {
    expect(
      (await registryAreasWithUnderline({ text: strip(HOUSE_EXTENDED), areas: NONE, pdf: buildFixturePdf([HOUSE_EXTENDED]) })).buildingFloorArea,
    ).toBe("85.10");
    expect(
      (await registryAreasWithUnderline({ text: strip(UNIT_CHANGED), areas: NONE, pdf: buildFixturePdf([UNIT_CHANGED]) })).unitFloorArea,
    ).toBe("64.10");
  });

  it("★履歴で読めなかった欄が無ければ PDF を読まない・文字だけで読めた値は変えない", async () => {
    let called = 0;
    const readLines = async () => {
      called++;
      return marked(LAND_CORRECTED);
    };
    const text = land(["┃１番１ │宅地 │ １２０：５０│余白 ┃"]);
    const areas = { ...NONE, landArea: "120.50" };
    expect(await registryAreasWithUnderline({ text, areas, pdf: Buffer.from("x"), readLines })).toEqual(areas);
    // 読めない理由が履歴でない(土地の表示が無い)ときも読まない
    expect(await registryAreasWithUnderline({ text: "文字だけ", areas: NONE, pdf: Buffer.from("x"), readLines })).toEqual(NONE);
    expect(called).toBe(0);
  });

  it("下線で決まった値は、履歴で読めなかった欄にだけ入れる", async () => {
    // 文字では土地だけが履歴。下線つきの行が(仮に)建物の値を返しても、建物の欄には入れない。
    const readLines = async () => marked(LAND_CORRECTED + "\n" + HOUSE_EXTENDED);
    const r = await registryAreasWithUnderline({ text: strip(LAND_CORRECTED), areas: NONE, pdf: Buffer.from("x"), readLines });
    expect(r).toEqual({ ...NONE, landArea: "110.00" });
  });

  it("PDF が無い(文字の貼り付け)・読めない・時間切れ・30ページ超は、今までどおり読まない(投げない)", async () => {
    const text = strip(LAND_CORRECTED);
    expect(await registryAreasWithUnderline({ text, areas: NONE, pdf: null })).toEqual(NONE);
    expect(await registryAreasWithUnderline({ text, areas: NONE, pdf: Buffer.from("not a pdf") })).toEqual(NONE);
    const fail = async () => {
      throw Object.assign(new Error("PDF read timed out"), { code: "PDF_READ_TIMEOUT" });
    };
    expect(await registryAreasWithUnderline({ text, areas: NONE, pdf: Buffer.from("x"), readLines: fail })).toEqual(NONE);
    const many = buildFixturePdf(Array.from({ length: REGISTRY_STRIKE_MAX_PAGES + 1 }, () => LAND_CORRECTED));
    expect(await registryAreasWithUnderline({ text, areas: NONE, pdf: many })).toEqual(NONE);
  });
});
