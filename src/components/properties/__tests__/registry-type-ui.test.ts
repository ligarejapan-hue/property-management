/**
 * 種類が空の謄本に「種類を付ける」(2026-12-12 発注者決定)。vitest は env=node なので元のソースで確かめる。
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("添付の謄本の行の「種類を付ける」", () => {
  const tab = read("src/components/properties/attachment-tab.tsx");
  it("謄本の行で種類が空のときだけ出す・物件を編集できる人だけ", () => {
    expect(tab).toContain("isRegistry && att.registryCertificateType == null && onRegistryTypeSet && (");
    expect(tab).toContain("onRegistryTypeSet={canApplyRegistry ? (type) => void handleRegistryTypeSet(att.id, type) : undefined}");
  });
  it("選んでから「付ける」を押して保存する(選んだだけでは保存しない)", () => {
    expect(tab).toContain("setRegistryTypeChoice(v === \"owner\" || v === \"all\" ? v : \"\");");
    expect(tab).toContain("onClick={() => { if (registryTypeChoice !== \"\") onRegistryTypeSet(registryTypeChoice); }}");
  });
  it("付けたら一覧と基本情報の件数を読み直す", () => {
    const handler = tab.slice(tab.indexOf("const handleRegistryTypeSet"), tab.indexOf("/** どの取引の書類かを決める"));
    expect(handler).toContain("await setRegistryAttachmentType(propertyId, id, type);");
    expect(handler).toContain("onRegistryMutated?.();");
  });
});
