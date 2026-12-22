/**
 * 画面の動きの改善 P6(M66・docs/ui-motion/plan.md): 表の中でそのまま直す。
 * 物件一覧の担当者(鉛筆・Enter で保存・Esc で取り消し)と、段取りの期限(Enter で保存・Esc で元に戻す)。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createInlineInputController, inlineEditKey } from "@/lib/ui/inline-edit";
import { InlineEditCell } from "@/components/ui/inline-edit-cell";
import { canInlineEditPropertyRow } from "@/lib/properties/inline-edit-access";
import { INLINE_VERSION_CONFLICT_HINT, buildInlinePropertyPatch, inlineSaveNeedsRefetch, saveInlinePropertyField } from "@/lib/properties/inline-save";
import { EDIT_LOCK_HEADER, EDIT_SCREEN_HEADER } from "@/lib/edit-lock/header-names";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("キーの決まり(inlineEditKey)", () => {
  it("Enter=保存・Esc=取り消し・ほかのキーは何もしない", () => {
    expect(inlineEditKey({ key: "Enter" })).toBe("save");
    expect(inlineEditKey({ key: "Escape" })).toBe("cancel");
    expect(inlineEditKey({ key: "a" })).toBeNull();
  });
  it("★日本語の変換中の Enter は保存にしない(isComposing・古いブラウザの keyCode 229)。変換中の Esc も取り消しにしない", () => {
    expect(inlineEditKey({ key: "Enter", isComposing: true })).toBeNull();
    expect(inlineEditKey({ key: "Enter", keyCode: 229 })).toBeNull();
    expect(inlineEditKey({ key: "Escape", isComposing: true })).toBeNull();
  });
});

describe("いつも入力欄の所(段取りの期限)の決まり", () => {
  const ev = (key: string, o: { isComposing?: boolean; keyCode?: number } = {}) => ({ key, ...o, preventDefault: vi.fn() });

  it("★Esc で元の値に戻し、そのあと欄から離れても保存しない", () => {
    const c = createInlineInputController();
    const onSave = vi.fn();
    const el = { value: "2026-12-25" };
    c.keyDown(ev("Escape"), el, "2026-12-20", onSave);
    expect(el.value).toBe("2026-12-20");
    c.blur(el, "2026-12-20", onSave);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("Esc のあと打ち直したら、離れたときの保存は今の動きに戻る", () => {
    const c = createInlineInputController();
    const onSave = vi.fn();
    const el = { value: "2026-12-25" };
    c.keyDown(ev("Escape"), el, "2026-12-20", onSave);
    c.blur(el, "2026-12-20", onSave);
    // 打ち直した=もう一度、離れたら保存する(今の動き)
    c.input();
    el.value = "2026-12-28";
    c.blur(el, "2026-12-20", onSave);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith("2026-12-28");
  });

  it("★変換中の Enter では保存しない(離れたときの保存は今のまま)", () => {
    const c = createInlineInputController();
    const onSave = vi.fn();
    const el = { value: "2026-12-25" };
    const e = ev("Enter", { isComposing: true });
    c.keyDown(e, el, "2026-12-20", onSave);
    expect(onSave).not.toHaveBeenCalled();
    expect(e.preventDefault).not.toHaveBeenCalled();
    c.keyDown(ev("Enter", { keyCode: 229 }), el, "2026-12-20", onSave);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("Enter で保存し、続けて離れても二重に送らない", () => {
    const c = createInlineInputController();
    const onSave = vi.fn();
    const el = { value: "2026-12-25" };
    c.keyDown(ev("Enter"), el, "2026-12-20", onSave);
    c.blur(el, "2026-12-20", onSave);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith("2026-12-25");
  });

  it("Esc をしていなければ、離れたときは今までどおり変わっていれば保存・同じなら送らない", () => {
    const c = createInlineInputController();
    const onSave = vi.fn();
    c.blur({ value: "2026-12-20" }, "2026-12-20", onSave);
    expect(onSave).not.toHaveBeenCalled();
    c.blur({ value: "2026-12-21" }, "2026-12-20", onSave);
    expect(onSave).toHaveBeenCalledWith("2026-12-21");
  });

  it("段取りの期限はこの決まりを使う(source)", () => {
    const src = read("src/components/deals/deal-schedule.tsx");
    expect(src).toContain("useInlineInput({ original: item.dueDate, onSave: (v) => actions.onUpdate(item.id, { dueDate: v }) })");
    expect(src).toContain("onKeyDown={dueKeys.onKeyDown} onInput={dueKeys.onInput} onBlur={dueKeys.onBlur}");
    // 前の「離れたら保存」だけの書き方は残さない(Esc のあとに保存してしまう)。
    expect(src).not.toContain("onBlur={(e) => { if (e.target.value && e.target.value !== item.dueDate)");
  });
});

describe("鉛筆を出すか(行ごと)", () => {
  const base = { canWriteProperty: true, usersReady: true };
  const row = (o: Partial<{ createdBy: string; assignedTo: string | null; version: number }> = {}) => ({ createdBy: "u-other", assignedTo: null, version: 3, ...o });

  it("★現地担当は、自分が作った物件・自分が担当の物件の行だけ", () => {
    const me = { id: "u-me", role: "field_staff" };
    expect(canInlineEditPropertyRow({ ...base, me, row: row() })).toBe(false);
    expect(canInlineEditPropertyRow({ ...base, me, row: row({ assignedTo: "u-another" }) })).toBe(false);
    expect(canInlineEditPropertyRow({ ...base, me, row: row({ createdBy: "u-me" }) })).toBe(true);
    expect(canInlineEditPropertyRow({ ...base, me, row: row({ assignedTo: "u-me" }) })).toBe(true);
  });
  it("事務・管理者は物件を直す権限があればどの行でも", () => {
    expect(canInlineEditPropertyRow({ ...base, me: { id: "u-me", role: "office_staff" }, row: row() })).toBe(true);
    expect(canInlineEditPropertyRow({ ...base, me: { id: "u-me", role: "admin" }, row: row() })).toBe(true);
  });
  it("★物件を直す権限が無い・担当者の選択肢が読めていない・自分や版や作った人が分からないときは出さない", () => {
    const me = { id: "u-me", role: "admin" };
    expect(canInlineEditPropertyRow({ ...base, canWriteProperty: false, me, row: row() })).toBe(false);
    expect(canInlineEditPropertyRow({ ...base, usersReady: false, me, row: row() })).toBe(false);
    expect(canInlineEditPropertyRow({ ...base, me: undefined, row: row() })).toBe(false);
    expect(canInlineEditPropertyRow({ ...base, me: { id: "u-me" }, row: row() })).toBe(false);
    expect(canInlineEditPropertyRow({ ...base, me, row: { createdBy: "x", assignedTo: null } })).toBe(false);
    expect(canInlineEditPropertyRow({ ...base, me, row: { assignedTo: null, version: 1 } })).toBe(false);
  });
});

describe("InlineEditCell", () => {
  const editor = () => <select />;
  it("★直せない行には鉛筆を出さない(値だけ)", () => {
    const html = renderToStaticMarkup(
      <InlineEditCell label="担当者" display="見本 太郎" initial="u1" canEdit={false} onSave={async () => {}} renderEditor={editor} />,
    );
    expect(html).toBe("見本 太郎");
  });
  it("直せる行には鉛筆をいつも出す(読み上げ「担当者を直す」)", () => {
    const html = renderToStaticMarkup(
      <InlineEditCell label="担当者" display="見本 太郎" initial="u1" canEdit onSave={async () => {}} renderEditor={editor} />,
    );
    expect(html).toContain('aria-label="担当者を直す"');
    expect(html).toContain("見本 太郎");
  });
  it("キーは inlineEditKey(変換中の Enter は保存しない)を通す・離れただけでは保存しない(source)", () => {
    const src = read("src/components/ui/inline-edit-cell.tsx");
    expect(src).toContain("inlineEditKey({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })");
    expect(src).not.toMatch(/onBlur=\{[^}]*save/);
  });
});

describe("物件一覧の担当者の保存", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stubFetch = (responses: Array<{ status: number; body: unknown }>) => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const r = responses.shift() ?? { status: 500, body: null };
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
    }));
    return calls;
  };

  it("★送る中身は、直した項目と版だけ", () => {
    expect(buildInlinePropertyPatch("assignedTo", "u2", 7)).toEqual({ assignedTo: "u2", version: 7 });
    expect(buildInlinePropertyPatch("assignedTo", null, 7)).toEqual({ assignedTo: null, version: 7 });
  });

  it("★今の保存の窓口へ PATCH・画面の印だけ付けて鍵は送らない・本文は担当者と版だけ・新しい版を返す", async () => {
    const calls = stubFetch([{ status: 200, body: { id: "p1", version: 8, updatedAt: "2026-12-22T09:00:00.000Z" } }]);
    const r = await saveInlinePropertyField("p1", "assignedTo", "u2", 7);
    expect(r).toEqual({ version: 8, updatedAt: "2026-12-22T09:00:00.000Z" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/properties/p1");
    expect(calls[0].init.method).toBe("PATCH");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers[EDIT_SCREEN_HEADER]).toBeTruthy();
    expect(headers[EDIT_LOCK_HEADER]).toBeUndefined();
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ assignedTo: "u2", version: 7 });
  });

  it("★先に保存されていたら、窓口の文に戻り方を足して知らせる(個人情報は足さない)", async () => {
    stubFetch([{ status: 409, body: { error: { message: "他のユーザーが先に更新しています。画面を再読み込みしてください。", code: "VERSION_CONFLICT" } } }]);
    await expect(saveInlinePropertyField("p1", "assignedTo", "u2", 7)).rejects.toMatchObject({
      code: "VERSION_CONFLICT",
      message: `他のユーザーが先に更新しています。画面を再読み込みしてください。${INLINE_VERSION_CONFLICT_HINT}`,
    });
  });

  it("★ほかの人が編集中なら、今の知らせと同じ組み立て(composeEditLockedMessage)を通す", async () => {
    // 2本目=編集中の人の問い合わせ(読めなければ窓口の文のまま)。
    stubFetch([
      { status: 423, body: { error: { message: "他の画面で編集中です", code: "EDIT_LOCKED" } } },
      { status: 500, body: null },
    ]);
    await expect(saveInlinePropertyField("p1", "assignedTo", "u2", 7)).rejects.toMatchObject({ code: "EDIT_LOCKED", message: "他の画面で編集中です" });
    const src = read("src/lib/properties/inline-save.ts");
    expect(src).toContain('composeEditLockedMessage("property", propertyId, envelope)');
  });

  it("★担当者・更新日で絞っている/並べている・担当分しか見られない役割なら、保存のあと一覧を読み直す(@codex #883 P2)", () => {
    const base = { assigneeFilter: "", updatedFrom: "", updatedTo: "", sort: "createdAt:desc", scopedRole: false };
    expect(inlineSaveNeedsRefetch(base)).toBe(false);
    expect(inlineSaveNeedsRefetch({ ...base, assigneeFilter: "u1" })).toBe(true);
    expect(inlineSaveNeedsRefetch({ ...base, updatedFrom: "2026-12-01" })).toBe(true);
    expect(inlineSaveNeedsRefetch({ ...base, updatedTo: "2026-12-31" })).toBe(true);
    expect(inlineSaveNeedsRefetch({ ...base, sort: "updatedAt:desc" })).toBe(true);
    expect(inlineSaveNeedsRefetch({ ...base, sort: "assignedTo:asc" })).toBe(true);
    expect(inlineSaveNeedsRefetch({ ...base, scopedRole: true })).toBe(true);
    const page = read("src/app/(dashboard)/properties/page.tsx");
    expect(page).toMatch(/if \(inlineSaveNeedsRefetch\(\{[\s\S]{0,200}\}\)\) \{\n\s+void fetchProperties\(\);\n\s+return;/);
  });

  it("一覧の画面は行ごとの決まりで鉛筆を出し、画面の印の部品を呼ぶ・一覧の窓口は版と作った人を返す(source)", () => {
    const page = read("src/app/(dashboard)/properties/page.tsx");
    expect(page).toContain("canEdit={canInlineEditPropertyRow({ canWriteProperty, usersReady: users.length > 0, me, row: property })}");
    expect(page).toContain("useEditScreenToken();");
    expect(page).toContain('saveInlinePropertyField(row.id, "assignedTo", next, row.version)');
    // ★先に保存されていたら、一覧を読み直しても消えない画面の上の知らせに残す(@codex #883 P2)。
    expect(page).toMatch(/e\.code === "VERSION_CONFLICT"\) \{\n\s+setInlineNotice\(e\.message\);\n\s+void fetchProperties\(\);/);
    expect(page).toContain("{inlineNotice && (");
    const api = read("src/app/api/properties/route.ts");
    expect(api).toMatch(/version: true,\n\s+createdBy: true,/);
  });
});
