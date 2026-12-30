import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RightsBody } from "../deal-registry-rights";
import type { RegistryRightsView } from "@/lib/deals/registry-rights";
import { REGISTRY_PAGE_LIMIT_NOTE } from "@/lib/registry-strike/history";

/** 架空データ */
type Ok = Extract<RegistryRightsView, { status: "ok" }>;
const ok = (over: Partial<Ok> = {}): Ok => ({
  status: "ok", attachmentCreatedAt: "2026-10-01T00:00:00.000Z", activeRights: [], cautions: [], notes: [],
  struck: { cancelled: { kouku: 0, otsuku: 0 }, formerOwnerCount: 0, formerOwners: [], entries: [] },
  ...over,
});
const render = (v: RegistryRightsView) => renderToStaticMarkup(<RightsBody rights={v} />);

describe("取引の登記の現況: 抹消済みの事項", () => {
  it("抹消済みの登記と過去の名義人を、札つきで残して出す(権利が残っていない謄本でも)", () => {
    const html = render(ok({
      struck: {
        cancelled: { kouku: 1, otsuku: 1 }, formerOwnerCount: 2,
        formerOwners: [
          { rank: "2", name: "架空不動産株式会社", share: null, reason: "cancelled" },
          { rank: "1", name: "甲野一郎", share: "2分の1", reason: "transferred" },
        ],
        entries: [
          { section: "甲区", rank: "2", annotation: null, purpose: "所有権移転", holder: null },
          { section: "乙区", rank: "1", annotation: "1", purpose: "1番根抵当権変更", holder: "株式会社架空銀行" },
        ],
      },
    }));
    expect(html).toContain("抵当権などは残っていません");
    expect(html).toContain("抹消済みの事項(登記 2件・過去の名義人 2名)");
    expect(html).toContain("今の所有者・残っている権利には入れていません");
    expect(html).toContain("架空不動産株式会社");
    expect(html).toContain("移転済み");
    expect(html).toContain("1番付記1号");
    expect(html.match(/data-testid="registry-former-owner"/g)).toHaveLength(2);
    expect(html.match(/data-testid="registry-cancelled-entry"/g)).toHaveLength(2);
  });

  it("残っている権利がある謄本でも、抹消済みは別の枠に出す(残っている権利の表に混ぜない)", () => {
    const html = render(ok({
      activeRights: [{ rank: "5", purpose: "抵当権設定", amount: "金1,000万円", holder: "架空信用保証株式会社" }],
      struck: {
        cancelled: { kouku: 0, otsuku: 1 }, formerOwnerCount: 0, formerOwners: [],
        entries: [{ section: "乙区", rank: "1", annotation: null, purpose: "根抵当権設定", holder: "株式会社架空銀行" }],
      },
    }));
    const active = html.slice(html.indexOf("抵当権などが残っています"), html.indexOf('data-testid="registry-struck"'));
    expect(active).toContain("架空信用保証株式会社");
    expect(active).not.toContain("株式会社架空銀行");
    expect(html.slice(html.indexOf('data-testid="registry-struck"'))).toContain("株式会社架空銀行");
  });

  it("名前を出せない人には、過去の名義人は人数だけ", () => {
    const html = render(ok({
      struck: {
        cancelled: { kouku: 1, otsuku: 0 }, formerOwnerCount: 3, formerOwners: [],
        entries: [{ section: "甲区", rank: "2", annotation: null, purpose: "(名義人)持分差押", holder: null }],
      },
    }));
    expect(html).toContain('data-testid="registry-former-owner-hidden"');
    expect(html).toContain("過去の名義人 3名(名前は、所有者の閲覧の権限がある人だけに表示)");
    expect(html).not.toContain('data-testid="registry-former-owner"');
  });

  it("抹消済みが無ければ枠を出さない・古いサーバーの返事(struck なし)でも壊れない", () => {
    expect(render(ok())).not.toContain("registry-struck");
    const old = { ...ok() } as Record<string, unknown>;
    delete old.struck;
    expect(render(old as unknown as RegistryRightsView)).toContain("抵当権などは残っていません");
  });

  it("30ページを超えて判定しなかった謄本は、「判定していません」と出す", () => {
    expect(render({ status: "unreadable", pageLimit: true })).toContain(REGISTRY_PAGE_LIMIT_NOTE);
    const plain = render({ status: "unreadable" });
    expect(plain).toContain("登記の現況を判定できませんでした");
    expect(plain).not.toContain("30ページ");
  });
});
