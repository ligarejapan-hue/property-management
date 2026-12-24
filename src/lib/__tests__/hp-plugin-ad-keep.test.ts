/**
 * HP の査定フォーム プラグイン 1.0.8(wordpress/ligare-satei-form-103)の、広告の印をタブの中に覚える JS と、
 * 管理画面で入れる社内システムの鍵の扱いを、PHP のソースから確かめる(2026-12-24 発注者決定)。
 *  - 同じタブの中で最初に来た広告を残す(LP の LP_CLICK_ID_KEEP_SCRIPT と同じ決まり)。
 *  - フォームの無いページ(HP の記事)でも覚える(wp_footer)。
 *  - 鍵は wp-config.php を優先・画面に値を出さない・自動で読み込まない option に置く。
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = readFileSync(path.join(process.cwd(), "wordpress/ligare-satei-form-103/ligare-satei-form.php"), "utf8").replace(/\r\n/g, "\n");

function between(s: string, a: string, b: string): string {
  const i = s.indexOf(a);
  expect(i, a).toBeGreaterThanOrEqual(0);
  const j = s.indexOf(b, i + a.length);
  expect(j, b).toBeGreaterThan(i);
  return s.slice(i + a.length, j);
}

const COMMON_JS = between(SRC, "<<<'LIGAREJS'\n", "\nLIGAREJS;");
const FORM_LINE = SRC.split("\n").find((l) => l.trim().startsWith("<script>(function(f){"))!;
const FORM_JS = between(FORM_LINE, "<script>", "</script>").replace(/<\?php echo self::ad_keep_js\(\);[^?]*\?>/, COMMON_JS);

type FakeInput = { name: string; value: string };
function makeEnv(search: string, stored: Record<string, string> | null, opts: { noStorage?: boolean; legacyGclid?: string } = {}) {
  const store = new Map<string, string>();
  if (stored) store.set("ligare_ad", JSON.stringify(stored));
  if (opts.legacyGclid) store.set("ligare_gclid", opts.legacyGclid);
  const sessionStorage = opts.noStorage ? undefined : {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  const window = { sessionStorage, URLSearchParams };
  const location = { search };
  return { window, location, store };
}
function runFooter(env: ReturnType<typeof makeEnv>) {
  new Function("window", "location", `${COMMON_JS}LG.keep();`)(env.window, env.location);
}
const NAMES = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "gbraid", "wbraid", "yclid", "oppref"];
function runForm(env: ReturnType<typeof makeEnv>) {
  const inputs: FakeInput[] = [{ name: "ligare_js", value: "" }, { name: "ligare_gclid", value: "" }, ...NAMES.map((n) => ({ name: `ligare_ad_${n}`, value: "" }))];
  const form = {
    querySelector(sel: string) {
      const m = /^input\[name="([^"]+)"\]$/.exec(sel);
      return m ? inputs.find((i) => i.name === m[1]) ?? null : null;
    },
    addEventListener() {},
  };
  const document = { currentScript: { closest: () => form } };
  new Function("window", "location", "document", FORM_JS)(env.window, env.location, document);
  const out: Record<string, string> = {};
  for (const i of inputs) if (i.value !== "" && i.name !== "ligare_js") out[i.name] = i.value;
  return out;
}
const kept = (env: ReturnType<typeof makeEnv>) => JSON.parse(env.store.get("ligare_ad") ?? "null");

describe("HP プラグイン: 広告の印をタブの中に覚える(同じタブで最初に来た広告)", () => {
  it("記事のページ(フォームなし)に広告から来たら覚え、あとで印の無い査定ページで申し込んでも残る", () => {
    const article = makeEnv("?utm_source=smartnews&utm_campaign=c1", null);
    runFooter(article);
    expect(kept(article)).toEqual({ utm_source: "smartnews", utm_campaign: "c1" });
    const form = makeEnv("", kept(article));
    expect(runForm(form)).toEqual({ ligare_ad_utm_source: "smartnews", ligare_ad_utm_campaign: "c1" });
  });
  it("あとから別の広告の印つき URL を開いても上書きしない(記事でもフォームでも)", () => {
    const env = makeEnv("?yclid=YSS.2&utm_source=yahoo", { gclid: "G1abc", utm_source: "google" });
    runFooter(env);
    expect(kept(env)).toEqual({ gclid: "G1abc", utm_source: "google" });
    // フォームも最初の印だけを送る(今の URL の yclid と混ぜない)
    expect(runForm(env)).toEqual({ ligare_ad_gclid: "G1abc", ligare_gclid: "G1abc", ligare_ad_utm_source: "google" });
    expect(kept(env)).toEqual({ gclid: "G1abc", utm_source: "google" });
  });
  it("まだ何も覚えていないときは、フォームのページの URL の印を覚えて送る", () => {
    const env = makeEnv("?oppref=op1", null);
    expect(runForm(env)).toEqual({ ligare_ad_oppref: "op1" });
    expect(kept(env)).toEqual({ oppref: "op1" });
  });
  it("印の無いページから入ったら何も覚えない(あとで広告の印つき URL を開いたらそれを覚える)", () => {
    const env = makeEnv("", null);
    runFooter(env);
    expect(env.store.has("ligare_ad")).toBe(false);
    const env2 = makeEnv("?gclid=G2xyz", null);
    runFooter(env2);
    expect(kept(env2)).toEqual({ gclid: "G2xyz" });
  });
  it("規則外の値(電話番号・メール)は URL からも覚えた値からも使わず、規則外だけなら覚えていないのと同じ", () => {
    const env = makeEnv("?gclid=090-1234-5678&yclid=a%40b.c", null);
    runFooter(env);
    expect(env.store.has("ligare_ad")).toBe(false);
    const env2 = makeEnv("?wbraid=WB1", { gclid: "090-1234-5678" });
    runFooter(env2);
    expect(kept(env2)).toEqual({ wbraid: "WB1" });
  });
  it("前の版が覚えた gclid(ligare_gclid)は、ほかに印が無いときだけ使う", () => {
    expect(runForm(makeEnv("", null, { legacyGclid: "OLDG1" }))).toEqual({ ligare_ad_gclid: "OLDG1", ligare_gclid: "OLDG1" });
    expect(runForm(makeEnv("?utm_source=yahoo", null, { legacyGclid: "OLDG1" }))).toEqual({ ligare_ad_utm_source: "yahoo" });
  });
  it("sessionStorage が使えない端末でも落ちず、URL の印だけはフォームで送る", () => {
    const env = makeEnv("?gclid=G1abc", null, { noStorage: true });
    expect(() => runFooter(env)).not.toThrow();
    expect(runForm(env)).toEqual({ ligare_ad_gclid: "G1abc", ligare_gclid: "G1abc" });
  });
  it("JS に && を書かない・クッキーや localStorage を使わない・外から来た値を埋め込まない", () => {
    for (const js of [COMMON_JS, FORM_JS]) {
      expect(js).not.toContain("&&");
      expect(js).not.toMatch(/cookie|localStorage/i);
    }
    expect(COMMON_JS).not.toContain("<?");
    expect(COMMON_JS).not.toContain("</");
    expect(SRC).toMatch(/add_action\( 'wp_footer', array\( \$this, 'ad_keep_footer' \)/);
  });
});

describe("HP プラグイン: 管理画面で入れる社内システムの鍵", () => {
  it("wp-config.php の鍵があればそれだけを使い、無いときだけ管理画面で入れた鍵を使う", () => {
    const fn = between(SRC, "private static function pm_secret() {", "\n\t}\n");
    const iConst = fn.indexOf("defined( 'LIGARE_PM_INQUIRY_SECRET' )");
    const iOpt = fn.indexOf("get_option( self::PM_SECRET_OPTION");
    expect(iConst).toBeGreaterThanOrEqual(0);
    expect(iOpt).toBeGreaterThan(iConst);
    // 定数があれば return で抜ける(管理画面の鍵に落ちない)
    expect(fn.slice(iConst, iOpt)).toMatch(/return strlen\( \$s \) >= 32 \? \$s : '';\n\t\t}/);
  });
  it("鍵の値を読むのは pm_secret だけ(画面・ログ・メールに出す経路が無い)", () => {
    expect(SRC.match(/get_option\( self::PM_SECRET_OPTION/g)).toHaveLength(1);
    const section = between(SRC, "private function pm_secret_section() {", "\n\t}\n");
    expect(section).not.toMatch(/pm_secret\(\)|PM_SECRET_OPTION/);
    expect(section).toContain('name="pm_secret" value=""');
    expect(section).toContain('autocomplete="new-password"');
    expect(SRC).not.toMatch(/error_log\(/);
  });
  it("保存は管理者だけ・nonce を確かめる・自動で読み込まない option に置き直す・形を確かめる", () => {
    const h = between(SRC, "public function handle_pm_secret() {", "\n\t}\n");
    expect(h.indexOf("current_user_can( 'manage_options' )")).toBeLessThan(h.indexOf("check_admin_referer( 'ligare_satei_pm_secret' )"));
    expect(h.indexOf("check_admin_referer")).toBeLessThan(h.indexOf("$_POST"));
    expect(h).toContain("add_option( self::PM_SECRET_OPTION, $raw, '', 'no' )");
    expect(h).toContain("preg_match( self::PM_SECRET_RE, $raw )");
    expect(h).not.toContain("sanitize_text_field( wp_unslash( $_POST['pm_secret']");
    // 戻り先の URL に鍵を載せない(結果の決まった値だけ)
    expect(h).toMatch(/'pm_key' => \$result/);
  });
  it("鍵の形: 空白なしの英数字・記号で 32〜256 字(社内システムの HP_INQUIRY_SECRET_MIN=32 と合う)", () => {
    const re = between(SRC, "const PM_SECRET_RE        = '", "';");
    const rx = new RegExp(re.slice(1, -1).replace(/\\x21/g, "\\x21").replace(/\\x7E/g, "\\x7E"));
    expect(rx.test("a".repeat(31))).toBe(false);
    expect(rx.test("a".repeat(32))).toBe(true);
    expect(rx.test("0123456789abcdef".repeat(4))).toBe(true);
    expect(rx.test("a".repeat(256))).toBe(true);
    expect(rx.test("a".repeat(257))).toBe(false);
    expect(rx.test("a".repeat(20) + " " + "b".repeat(20))).toBe(false);
  });
  it("版は 1.0.8", () => {
    expect(SRC).toContain(" * Version: 1.0.8\n");
    expect(SRC).toContain("const VERSION    = '1.0.8';");
  });
});
