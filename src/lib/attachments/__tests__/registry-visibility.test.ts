import { describe, it, expect } from "vitest";
import { canPreviewRegistry, registryVisibilityWhere } from "../registry-visibility";

const p = (granted: boolean) => [{ resource: "registry_pdf", action: "preview", granted }];

describe("registryVisibilityWhere(謄本PDFの行を見せてよいか)", () => {
  it("preview があれば何も足さない", () => {
    expect(canPreviewRegistry(p(true) as never)).toBe(true);
    expect(registryVisibilityWhere(p(true) as never)).toEqual({});
  });
  it("preview が無い・外されている → 謄本を除く", () => {
    expect(registryVisibilityWhere([] as never)).toEqual({ NOT: { type: "registry" } });
    expect(registryVisibilityWhere(p(false) as never)).toEqual({ NOT: { type: "registry" } });
  });
  it("download だけでは見せない(preview が前提)", () => {
    expect(canPreviewRegistry([{ resource: "registry_pdf", action: "download", granted: true }] as never)).toBe(false);
  });
});
