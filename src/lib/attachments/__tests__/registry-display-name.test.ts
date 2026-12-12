import { describe, it, expect } from "vitest";
import {
  registryDisplayName,
  isAutoFetchedRegistry,
  isAutoFetchedRegistryFile,
  registryContentDisposition,
  registryNameSequences,
  toJstDateMinute,
  REGISTRY_ASCII_FALLBACK_NAME,
} from "../registry-display-name";

const JST_NOON = new Date("2026-08-25T03:00:00.000Z"); // JST 12:00

describe("registryDisplayName（謄本の表示名は1本の決まりごとで作る）", () => {
  it("種別と登録日から名前を組み立てる", () => {
    expect(registryDisplayName("owner", JST_NOON)).toBe(
      "謄本(所有者事項)_2026-08-25_1200.pdf",
    );
    expect(registryDisplayName("all", JST_NOON)).toBe(
      "謄本(全部事項)_2026-08-25_1200.pdf",
    );
  });

  it("種別が分からない（手作業で取り込んだ）分は種別なしの謄本", () => {
    expect(registryDisplayName(null, JST_NOON)).toBe("謄本_2026-08-25_1200.pdf");
    expect(registryDisplayName(undefined, JST_NOON)).toBe("謄本_2026-08-25_1200.pdf");
    expect(registryDisplayName("unknown-value", JST_NOON)).toBe(
      "謄本_2026-08-25_1200.pdf",
    );
  });

  it("日付が無い・読めないときは日付を付けない（壊れた名前にしない）", () => {
    expect(registryDisplayName("owner")).toBe("謄本(所有者事項).pdf");
    expect(registryDisplayName("owner", null)).toBe("謄本(所有者事項).pdf");
    expect(registryDisplayName("owner", "")).toBe("謄本(所有者事項).pdf");
    expect(registryDisplayName("owner", "not-a-date")).toBe(
      "謄本(所有者事項).pdf",
    );
    expect(registryDisplayName(null)).toBe("謄本.pdf");
  });

  it("日付は日本時間で数える（UTCの日付境界に引きずられない）", () => {
    // UTC では 2026-08-24、日本時間では 2026-08-25。
    const lateNightJst = new Date("2026-08-24T15:30:00.000Z");
    expect(registryDisplayName("owner", lateNightJst)).toBe(
      "謄本(所有者事項)_2026-08-25_0030.pdf",
    );
    // UTC では 2026-08-25、日本時間でも 2026-08-25（朝）。
    const morningJst = new Date("2026-08-24T23:30:00.000Z");
    expect(registryDisplayName("owner", morningJst)).toBe(
      "謄本(所有者事項)_2026-08-25_0830.pdf",
    );
  });

  it("文字列・数値の日時も同じ結果になる", () => {
    expect(registryDisplayName("owner", JST_NOON.toISOString())).toBe(
      "謄本(所有者事項)_2026-08-25_1200.pdf",
    );
    expect(registryDisplayName("owner", JST_NOON.getTime())).toBe(
      "謄本(所有者事項)_2026-08-25_1200.pdf",
    );
  });

  it("組み立てた名前にファイル名として使えない文字を混ぜない", () => {
    for (const cert of ["owner", "all", null, undefined, "x"]) {
      const name = registryDisplayName(cert, JST_NOON);
      expect(name).not.toMatch(/[\/:*?"<>|]/);
      expect(name.endsWith(".pdf")).toBe(true);
    }
  });
});

describe("isAutoFetchedRegistry（自動取得で入った分だけを見分ける）", () => {
  it("種別が記録されているものだけが自動取得（有料取得の成果物）", () => {
    expect(isAutoFetchedRegistry("owner")).toBe(true);
    expect(isAutoFetchedRegistry("all")).toBe(true);
  });

  it("手作業の取り込みは種別が記録されないので false", () => {
    expect(isAutoFetchedRegistry(null)).toBe(false);
    expect(isAutoFetchedRegistry(undefined)).toBe(false);
    expect(isAutoFetchedRegistry("")).toBe(false);
    expect(isAutoFetchedRegistry("owner ")).toBe(false);
    expect(isAutoFetchedRegistry("ALL")).toBe(false);
  });
});

describe("registryContentDisposition（保存名はサーバーのヘッダが決める）", () => {
  it("ダウンロードのときは日本語名を付け、ASCII のフォールバックも残す", () => {
    const v = registryContentDisposition({
      downloadIntent: true,
      certType: "owner",
      createdAt: JST_NOON,
    });
    expect(v.startsWith("attachment; ")).toBe(true);
    expect(v).toContain(`filename="${REGISTRY_ASCII_FALLBACK_NAME}"`);
    const ext = v.split("filename*=UTF-8''")[1];
    expect(ext).toBeDefined();
    expect(decodeURIComponent(ext)).toBe("謄本(所有者事項)_2026-08-25_1200.pdf");
  });

  it("プレビューのときは従来どおり inline のみ（保存名を付けない）", () => {
    expect(
      registryContentDisposition({
        downloadIntent: false,
        certType: "owner",
        createdAt: JST_NOON,
      }),
    ).toBe("inline");
  });

  it("ヘッダ値に改行や生の日本語を混ぜない（ヘッダ分割・非ASCIIの事故を防ぐ）", () => {
    for (const cert of ["owner", "all", null, undefined]) {
      const v = registryContentDisposition({
        downloadIntent: true,
        certType: cert,
        createdAt: JST_NOON,
      });
      expect(v).not.toMatch(/[\r\n]/);
      expect(v).toMatch(/^[\x20-\x7e]*$/);
    }
  });

  it("RFC 5987 が許さない文字は残さない（丸括弧をそのままヘッダに出さない）", () => {
    const v = registryContentDisposition({
      downloadIntent: true,
      certType: "owner",
      createdAt: JST_NOON,
    });
    const ext = v.split("filename*=UTF-8''")[1];
    // encodeURIComponent は "(" ")" を残してしまうので、それでは足りない。
    expect(ext).not.toContain("(");
    expect(ext).not.toContain(")");
    expect(ext).toContain("%28");
    expect(ext).toContain("%29");
    // 通ってよいのは attr-char か %XX だけ。
    expect(ext.replace(/%[0-9A-F]{2}/g, "")).toMatch(/^[A-Za-z0-9!#$&+\-.^_`|~]*$/);
  });

  it("ASCII のフォールバックは従来と同じ registry.pdf のまま", () => {
    expect(REGISTRY_ASCII_FALLBACK_NAME).toBe("registry.pdf");
  });
});

describe("REGISTRY_STORED_FILE_NAME（保存名は全経路で同じ）", () => {
  it("取得経路ごとに違う名前を作らない", async () => {
    const { REGISTRY_STORED_FILE_NAME } = await import(
      "../registry-display-name"
    );
    expect(REGISTRY_STORED_FILE_NAME).toBe("謄本.pdf");
    // 受付番号など、行ごとに変わる値を名前に混ぜない。
    expect(REGISTRY_STORED_FILE_NAME).not.toMatch(/registry-(auto|recovered)-/);
  });
});

describe("isAutoFetchedRegistryFile(管理画面で決まった名前に揃えるか・2026-12-12)", () => {
  it("種別があり、機械の名前なら自動取得", () => {
    expect(isAutoFetchedRegistryFile("owner", "謄本.pdf")).toBe(true);
    expect(isAutoFetchedRegistryFile("all", "registry-auto-2024-000123.pdf")).toBe(true);
    expect(isAutoFetchedRegistryFile("all", "registry-recovered-2024-000123.pdf")).toBe(true);
  });
  it("手で入れた謄本は、種別が入っていても元の名前のまま(自動取得にしない)", () => {
    expect(isAutoFetchedRegistryFile("owner", "架空市架空町1番1_所有者事項.pdf")).toBe(false);
    expect(isAutoFetchedRegistryFile("all", "スキャン_20261212.pdf")).toBe(false);
  });
  it("種別が無ければ自動取得ではない", () => {
    expect(isAutoFetchedRegistryFile(null, "謄本.pdf")).toBe(false);
    expect(isAutoFetchedRegistryFile(undefined, "registry-auto-1.pdf")).toBe(false);
  });
});

describe("時刻と同じ分の番号(2026-12-13 発注者決定)", () => {
  const T = "11111111-1111-4111-8111-111111111111";
  const row = (id: string, iso: string, cert: string | null = "all", targetId = T) => ({
    id,
    targetType: "property",
    targetId,
    createdAt: new Date(iso),
    registryCertificateType: cert,
  });

  it("1件だけの日も日本時間の時分を付ける(2件目が来ても1件目の名前は変わらない)", () => {
    expect(registryDisplayName("all", new Date("2026-12-12T13:58:00.000Z"))).toBe(
      "謄本(全部事項)_2026-12-12_2258.pdf",
    );
  });

  it("同じ日の2件は名前が違う", () => {
    const rows = [row("a", "2026-12-12T01:00:00.000Z"), row("b", "2026-12-12T13:58:00.000Z")];
    const seqs = registryNameSequences(rows);
    const names = rows.map((r) => registryDisplayName(r.registryCertificateType, r.createdAt, seqs.get(r.id)));
    expect(names).toEqual(["謄本(全部事項)_2026-12-12_1000.pdf", "謄本(全部事項)_2026-12-12_2258.pdf"]);
  });

  it("同じ分の2件目以降は _2 _3(登録日時の古い順・同時刻なら id 順)", () => {
    const rows = [
      row("c", "2026-12-12T13:58:59.999Z"),
      row("b", "2026-12-12T13:58:10.000Z"),
      row("a", "2026-12-12T13:58:10.000Z"),
    ];
    const seqs = registryNameSequences(rows);
    expect(seqs.get("a")).toBe(1);
    expect(seqs.get("b")).toBe(2);
    expect(seqs.get("c")).toBe(3);
    expect(registryDisplayName("all", rows[2].createdAt, seqs.get("a"))).toBe("謄本(全部事項)_2026-12-12_2258.pdf");
    expect(registryDisplayName("all", rows[1].createdAt, seqs.get("b"))).toBe("謄本(全部事項)_2026-12-12_2258_2.pdf");
    expect(registryDisplayName("all", rows[0].createdAt, seqs.get("c"))).toBe("謄本(全部事項)_2026-12-12_2258_3.pdf");
  });

  it("番号を数えるまとまりは 対象・名前の種類・分 ごと(違えば番号を付けない)", () => {
    const seqs = registryNameSequences([
      row("a", "2026-12-12T13:58:10.000Z", "all"),
      row("b", "2026-12-12T13:58:20.000Z", "owner"), // 種類が違う
      row("c", "2026-12-12T13:58:30.000Z", "all", "22222222-2222-4222-8222-222222222222"), // 物件が違う
      row("d", "2026-12-12T13:59:00.000Z", "all"), // 次の分
      row("e", "2026-12-12T13:58:40.000Z", null),
      row("f", "2026-12-12T13:58:50.000Z", "unknown"), // 種類なしと同じ名前になるので同じまとまり
    ]);
    expect([...seqs.entries()].sort()).toEqual([
      ["a", 1], ["b", 1], ["c", 1], ["d", 1], ["e", 1], ["f", 2],
    ]);
  });

  it("番号 1・空・おかしな値では何も付けない", () => {
    const t = new Date("2026-12-12T13:58:00.000Z");
    for (const v of [1, 0, -2, 1.5, null, undefined, Number.NaN]) {
      expect(registryDisplayName("all", t, v)).toBe("謄本(全部事項)_2026-12-12_2258.pdf");
    }
  });

  it("時分は日本時間(日付の境目もいっしょにずれる)", () => {
    expect(toJstDateMinute(new Date("2026-12-31T15:05:00.000Z"))).toEqual({ date: "2027-01-01", hhmm: "0005" });
    expect(toJstDateMinute(new Date("2026-12-12T14:59:59.999Z"))).toEqual({ date: "2026-12-12", hhmm: "2359" });
    expect(toJstDateMinute(null)).toBeNull();
  });

  it("Content-Disposition にも同じ番号が入り、ASCII のフォールバックは registry.pdf のまま", () => {
    const v = registryContentDisposition({
      downloadIntent: true,
      certType: "all",
      createdAt: new Date("2026-12-12T13:58:30.000Z"),
      sameMinuteSeq: 2,
    });
    expect(v).toContain('filename="registry.pdf"');
    expect(decodeURIComponent(v.split("filename*=UTF-8''")[1])).toBe("謄本(全部事項)_2026-12-12_2258_2.pdf");
  });
});
