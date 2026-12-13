/**
 * 広告用の公開ページ(GET /lp/<公開名>)の読み込み(設計 2026-10-20 §1)。
 *  - 公開ゲート(SALE_DM_LP_PUBLIC_ENABLED)・公開名の規則・削除済みでない・「使う」・文章あり、をすべて満たすときだけページ。
 *  - 物件を差し込まない(所在・種別は null=一般形)。宛先が無いので配信停止・電話タップの計測も無い。
 *  - 設定は loadSaleDmPublicPageConfig(描画に要る列だけ・課金APIキーは読まない)。
 *  - 申込フォームにボット対策の印(lp_t・lp_ts・lp_js・lp-form-stamp.ts・2026-11-24)。
 *  - 売却の代表LP の比較テスト(2026-11-24): 公開名が LP_DESIGN_BY_SLUG にあれば、上の条件をすべて満たしたうえで新しい見た目で描く。
 *  - 検索に載せる公開LP(2026-12-07・DMの種類の「検索に載せるときのリンクの名前」が入っているもの=lp-search-index.ts):
 *    index,follow・canonical(印なし)・公開中のほかの載せる LP へのリンク。
 */
import { loadSaleDmPublicPageConfig } from "./config-store";
import { buildLpRenderInput, hasRenderableLpVariant, type LpSourceRows } from "./lp-render-input";
import { renderLpPage } from "./lp-page";
import { lpCompareVariantForSlug, lpDesignForSlug, renderLpDesignPage } from "./lp-design-pages";
import { DEFAULT_PRIVACY_TEXT } from "./privacy-text";
import { deriveLpFormStampKey, issueLpFormStamp } from "./lp-form-stamp";
import { lpRecaptchaSiteKey } from "./lp-recaptcha";
import { normalizePublicSlug, readAdParams, buildPublicLpHeaders, publicLpPath, publicLpUrl, safeAdQuery } from "./lp-public";
import { listPublishedSearchLps, relatedLpLinks, searchLinkLabelOf, type SearchIndexClientLike } from "./lp-search-index";

export interface PublicLpScenarioRow {
  id: string;
  name: string;
  /** 添え書きを決める(種類ごと・2026-11-08)。 */
  autoKey: string | null;
  /** 検索に載せるときのリンクの名前(空=載せない・2026-12-09)。 */
  searchLinkLabel: string | null;
  lpHeadline: string | null;
  lpLead: string | null;
  lpBodyText: string | null;
  lpFaqJson: unknown;
  media: LpSourceRows["media"];
}

export interface PublicLpClientLike {
  dmScenario: {
    findFirst: (args: {
      where: { publicSlug: string; deletedAt: null; active: true };
      select: {
        id: true; name: true; autoKey: true; searchLinkLabel: true; lpHeadline: true; lpLead: true; lpBodyText: true; lpFaqJson: true;
        media: { select: { slot: true; heading: true; figureKind: true; asset: { select: { publicId: true; width: true; height: true; deletedAt: true } } }; orderBy: { sortOrder: "asc" } };
      };
    }) => Promise<PublicLpScenarioRow | null>;
    findMany: SearchIndexClientLike["dmScenario"]["findMany"];
  };
}

export type PublicLpPage =
  | { kind: "none" }
  | { kind: "page"; html: string; headers: Record<string, string>; scenarioId: string; scenarioName: string };

export async function loadPublicLpPage(
  client: PublicLpClientLike,
  rawSlug: string,
  query: (key: string) => string | null,
): Promise<PublicLpPage> {
  const cfg = await loadSaleDmPublicPageConfig();
  if (!cfg.lpPublicEnabled) return { kind: "none" };
  const normalized = normalizePublicSlug(rawSlug);
  if (normalized.kind !== "ok") return { kind: "none" };
  const slug = normalized.value;

  const s = await client.dmScenario.findFirst({
    where: { publicSlug: slug, deletedAt: null, active: true },
    select: {
      id: true, name: true, autoKey: true, searchLinkLabel: true, lpHeadline: true, lpLead: true, lpBodyText: true, lpFaqJson: true,
      media: {
        select: { slot: true, heading: true, figureKind: true, asset: { select: { publicId: true, width: true, height: true, deletedAt: true } } },
        orderBy: { sortOrder: "asc" },
      },
    },
  });
  if (!s) return { kind: "none" };
  // フォームを出す条件は DM 用と同じ関数(hasRenderableLpVariant)=見出しと本文の両方が空白以外。
  if (!hasRenderableLpVariant({ headline: s.lpHeadline, bodyText: s.lpBodyText })) return { kind: "none" };
  const variant = { headline: s.lpHeadline ?? "", bodyText: s.lpBodyText ?? "" };

  const base = (cfg.trackingBaseUrl ?? "").replace(/\/+$/, "");
  const path = publicLpPath(slug);
  const hero = s.media.find((m) => m.slot === "hero")?.asset;
  const heroImage = hero && !hero.deletedAt ? hero : null;
  const input = buildLpRenderInput(
    {
      variant: { headline: variant.headline, lead: s.lpLead, bodyText: variant.bodyText, faqJson: s.lpFaqJson },
      media: s.media,
      property: { address: null, propertyType: null },
      company: { senderName: cfg.senderName, senderContact: cfg.senderContact },
      scenario: { autoKey: s.autoKey },
    },
    {
      mode: "public",
      unsubscribeUrl: null,
      phoneTapToken: null,
      form: { action: `${path}/inquiry`, privacyText: cfg.privacyText ?? DEFAULT_PRIVACY_TEXT, disabled: false },
      public: {
        adParams: readAdParams(query),
        safeQuery: safeAdQuery(readAdParams(query)),
        google: cfg.google,
        og: { url: `${base}${path}`, imageUrl: heroImage ? `${base}/lp-assets/${heroImage.publicId}` : null },
        // ボット対策の印(表示の時刻と署名)。鍵(NEXTAUTH_SECRET)が無ければ null=隠し欄を出さず、受け口は「署名なし」で受け付ける。
        formStamp: issueLpFormStamp(slug, Date.now(), deriveLpFormStampKey()),
        // reCAPTCHA v3(env のキーが両方あるときだけ・無ければ null=お断り文だけ出る)。
        recaptchaSiteKey: lpRecaptchaSiteKey(),
        // 検索に載せる種類(リンクの名前あり)だけ。リンクは公開の条件を満たすものだけ(自分は上で確かめ済み)。
        search: searchLinkLabelOf(s.searchLinkLabel)
          ? { canonicalUrl: publicLpUrl(slug, cfg.trackingBaseUrl), related: relatedLpLinks(slug, await listPublishedSearchLps(client)) }
          : null,
      },
    },
  );
  const design = lpDesignForSlug(slug);
  const html = design ? renderLpDesignPage(design, input, lpCompareVariantForSlug(slug)) : renderLpPage(input);
  return { kind: "page", html, headers: buildPublicLpHeaders(cfg.google, input.public?.recaptchaSiteKey ?? null), scenarioId: s.id, scenarioName: s.name };
}
