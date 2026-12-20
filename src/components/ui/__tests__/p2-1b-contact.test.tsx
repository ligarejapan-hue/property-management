/**
 * 画面の動きの改善 P2-1b(M24 電話・メール・郵便番号の欄を、打ちながら確かめる)。
 * vitest は node 環境のため、決まりは純関数で、描画は renderToStaticMarkup、配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { FocusEvent } from "react";
import {
  CONTACT_CHECK_START,
  contactAfterBlur,
  contactAfterInput,
  contactCheckView,
  contactFormatMessage,
  contactFormatOk,
  type ContactKind,
} from "@/lib/ui/contact-format";
import { createOwnerSchema, updateOwnerSchema } from "@/lib/validators";
import { ContactCheck, type ContactInputProps } from "../contact-check";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("形の決まり(今ある決まりを使う)", () => {
  it("空欄・空白だけは確かめない", () => {
    for (const k of ["zip", "tel", "email"] as const) {
      expect(contactFormatOk(k, "")).toBeNull();
      expect(contactFormatOk(k, "  　")).toBeNull();
    }
  });

  it("郵便番号は7けた(ハイフン・全角も可)", () => {
    expect(contactFormatOk("zip", "1000005")).toBe(true);
    expect(contactFormatOk("zip", "100-0005")).toBe(true);
    expect(contactFormatOk("zip", "１００－０００５")).toBe(true);
    expect(contactFormatOk("zip", "100-000")).toBe(false);
    expect(contactFormatOk("zip", "SW1A 1AA")).toBe(false);
  });

  it("電話はハイフンを入れる決まりと同じ(0から始まる正しい桁)", () => {
    expect(contactFormatOk("tel", "090-1234-5678")).toBe(true);
    expect(contactFormatOk("tel", "09012345678")).toBe(true);
    expect(contactFormatOk("tel", "0312345678")).toBe(true);
    expect(contactFormatOk("tel", "12345")).toBe(false);
    expect(contactFormatOk("tel", "090-1234")).toBe(false);
  });

  it("メールは保存のときのサーバーの確かめと同じ答え(前後の空白は送る前に外す)", () => {
    const samples = ["a@example.com", " a@example.com ", "a.b+c@example.co.jp", "a@b", "abc", "a@@example.com", "a @example.com", "あ@example.com"];
    for (const s of samples) {
      const server = updateOwnerSchema.shape.email.safeParse(s.trim()).success;
      expect(contactFormatOk("email", s), s).toBe(server);
      expect(createOwnerSchema.shape.email.safeParse(s.trim()).success, s).toBe(server);
    }
  });

  it("知らせの文は打った中身を繰り返さない・保存を止めるかを書く", () => {
    expect(contactFormatMessage("zip")).toContain("このままでも保存できます");
    expect(contactFormatMessage("tel")).toBe("電話番号の桁をご確認ください(このままでも保存できます)");
    expect(contactFormatMessage("email")).toContain("このままでも保存できます");
    expect(contactFormatMessage("email", true)).toContain("このままでは保存できません");
  });
});

describe("打つ・離れるの移り変わり(部品はこの純関数のとおりに動く)", () => {
  type Step = ["input" | "blur", string];
  const run = (kind: ContactKind, steps: Step[]) => {
    let s = CONTACT_CHECK_START;
    const views = steps.map(([ev, text]) => {
      s = ev === "input" ? contactAfterInput(s, kind, text) : contactAfterBlur(s, kind, text);
      return contactCheckView(s, kind, text);
    });
    return views;
  };

  it("形が合うまで打つと、合った時点でチェック(知らせは出ない)", () => {
    const v = run("tel", [["input", "090"], ["input", "090-1234"], ["input", "090-1234-5678"]]);
    expect(v.map((x) => x.check)).toEqual([false, false, true]);
    expect(v.every((x) => !x.warn)).toBe(true);
  });

  it("違う形のまま打っている間は責めず、離れたときだけ知らせる", () => {
    const v = run("zip", [["input", "100"], ["input", "100-00"], ["blur", "100-00"]]);
    expect(v.map((x) => x.warn)).toEqual([false, false, true]);
    expect(v.every((x) => !x.check)).toBe(true);
  });

  it("知らせたあと、直すと(合った時点で)知らせが消えてチェック", () => {
    const v = run("email", [["input", "a@"], ["blur", "a@"], ["input", "a@example"], ["input", "a@example.com"]]);
    expect(v.map((x) => x.warn)).toEqual([false, true, true, false]);
    expect(v[3].check).toBe(true);
  });

  it("知らせたあと、空にすると知らせが消える(空欄は確かめない)", () => {
    const v = run("tel", [["input", "12"], ["blur", "12"], ["input", ""]]);
    expect(v.map((x) => x.warn)).toEqual([false, true, false]);
    expect(v[2].check).toBe(false);
  });

  it("知らせたあと、直してからまた崩しても、離れるまでは責めない", () => {
    const v = run("zip", [["input", "12"], ["blur", "12"], ["input", "1000005"], ["input", "100000"], ["blur", "100000"]]);
    expect(v.map((x) => x.warn)).toEqual([false, true, false, false, true]);
  });

  it("打たずに開いた値には、合っていてもチェックを出さない。離れたときは確かめる", () => {
    expect(contactCheckView(CONTACT_CHECK_START, "zip", "1000005")).toEqual({ check: false, warn: false });
    const s = contactAfterBlur(CONTACT_CHECK_START, "zip", "12");
    expect(contactCheckView(s, "zip", "12")).toEqual({ check: false, warn: true });
  });

  it("外から値が直った(住所からの自動入力・整形)ら、今の値で知らせを消す", () => {
    const s = contactAfterBlur(contactAfterInput(CONTACT_CHECK_START, "zip", "12"), "zip", "12");
    expect(contactCheckView(s, "zip", "12").warn).toBe(true);
    expect(contactCheckView(s, "zip", "100-0005")).toEqual({ check: true, warn: false });
  });
});

describe("ContactCheck の描画", () => {
  it("欄を離れたとき、渡した今までの処理(電話のハイフン入れ)を呼ぶ", () => {
    let got: ContactInputProps | null = null;
    const formatted: string[] = [];
    renderToStaticMarkup(
      <ContactCheck kind="tel" value="09012345678" onBlur={() => formatted.push("formatPhoneJp")}>
        {(p) => {
          got = p;
          return <input value="09012345678" readOnly {...p} />;
        }}
      </ContactCheck>,
    );
    const props = got as unknown as ContactInputProps;
    props.onBlur({ currentTarget: { value: "09012345678" } } as unknown as FocusEvent<HTMLInputElement>);
    expect(formatted).toEqual(["formatPhoneJp"]);
  });

  it("部品は移り変わりを純関数に任せる(自分で別の決まりを持たない)", () => {
    const src = read("src/components/ui/contact-check.tsx");
    expect(src).toContain("contactAfterInput(s, kind, text)");
    expect(src).toContain("contactAfterBlur(s, kind, text)");
    expect(src).toContain("contactCheckView(state, kind, value)");
    expect(src).not.toContain("contactFormatOk(");
    // 今までの処理を先に呼ぶ(ハイフンを入れてから確かめる)。
    expect(src).toMatch(/onBlur: \(e\) => \{\n\s+const text = e\.currentTarget\.value;\n\s+onBlur\?\.\(\);/);
  });

  const render = (value: string, saveChecks = false) => {
    let got: ContactInputProps | null = null;
    const html = renderToStaticMarkup(
      <ContactCheck kind="email" value={value} saveChecks={saveChecks}>
        {(p) => {
          got = p;
          return <input value={value} readOnly {...p} />;
        }}
      </ContactCheck>,
    );
    return { html, props: got as unknown as ContactInputProps };
  };

  it("開いたときは、正しい値でもチェックを出さず、違う値でも責めない", () => {
    for (const v of ["a@example.com", "abc", ""]) {
      const { html, props } = render(v);
      expect(html).toContain('data-pm-check="off"');
      expect(html).not.toContain('role="status"');
      expect(html).not.toContain("aria-invalid");
      expect(props["aria-invalid"]).toBeUndefined();
      expect(typeof props.onInput).toBe("function");
      expect(typeof props.onBlur).toBe("function");
    }
  });

  it("チェックは読み上げない(色と形だけ)・欄の右に重ねる", () => {
    const { html } = render("a@example.com");
    expect(html).toMatch(/<span data-pm-check="off" aria-hidden="true" class="pointer-events-none absolute right-2/);
    expect(html).toContain('<div class="relative">');
  });
});

describe("動きを減らす設定", () => {
  it("チェックが薄く出る動きは no-preference の中だけ", () => {
    const css = read("src/app/globals.css");
    const block = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference) {\n  [data-pm-unsaved]"));
    const end = block.indexOf("\n}\n");
    expect(block.slice(0, end)).toMatch(/\[data-pm-check\] \{\n\s+transition:\n\s+opacity var\(--pm-dur-hover\)[^;]*,\n\s+scale var\(--pm-dur-hover\)/);
    expect(css.split("[data-pm-check]").length - 1).toBe(1);
  });
});

describe("5つの画面の配線", () => {
  const PROPERTY = "src/app/(dashboard)/properties/[id]/page.tsx";
  const LINK = "src/components/owners/owner-link-modal.tsx";
  const NEW_PROPERTY = "src/components/properties/new-property-modal.tsx";
  const BUILDINGS = "src/app/(dashboard)/buildings/page.tsx";
  const BUILDING = "src/app/(dashboard)/buildings/[id]/page.tsx";

  it.each([
    [PROPERTY, ["tel", "zip", "email"]],
    [LINK, ["tel", "zip", "zip", "email"]],
    [NEW_PROPERTY, ["zip"]],
    [BUILDINGS, ["zip"]],
    [BUILDING, ["zip"]],
  ])("%s: 欄を部品で包み、部品の印を欄へ渡す", (rel, kinds) => {
    const src = read(rel);
    expect([...src.matchAll(/<ContactCheck[\s\S]{0,80}?kind="(\w+)"/g)].map((m) => m[1])).toEqual(kinds);
    const spreads = src.split("{...check}").length - 1;
    expect(spreads).toBe(kinds.length);
  });

  it("所有者のメールは、サーバーも止めるので「保存できません」の知らせ", () => {
    for (const rel of [PROPERTY, LINK]) {
      expect(read(rel)).toMatch(/<ContactCheck kind="email" value=\{form\.email\} saveChecks>/);
    }
  });

  it("今までの、打っている間に出ていた電話の知らせは無くした(離れたときだけにした)", () => {
    for (const rel of [PROPERTY, LINK]) {
      const src = read(rel);
      expect(src).not.toContain("!isValidPhoneJp(form.phone)");
      expect(src).not.toContain("電話番号の桁をご確認ください");
    }
  });
});
