-- 検索に載せるときのリンクの名前(DMの種類ごと・2026-12-09 発注者)。空(NULL)=検索に載せない。
-- これまでコードの対応表(lp-search-index.ts の LP_SEARCH_INDEX_SLUGS)に書いていた6つの公開名に、
-- 同じ名前を入れる=反映の前後で検索に載る LP・リンクの文は変わらない(並びは「並び順」に合わせる)。
-- 列を1つ足して、その6行に値を入れるだけ(ほかの列・ほかの行は触らない)。
-- 戻すとき: この列を DROP するだけ(古いコードは対応表を使うので、列が残っていても害はない)。

-- AlterTable
ALTER TABLE "dm_scenarios" ADD COLUMN "search_link_label" TEXT;

-- 今の6つ(公開名が一致する行だけ・無い公開名は何もしない)
UPDATE "dm_scenarios" SET "search_link_label" = CASE "public_slug"
    WHEN 'ittou-apartment' THEN '一棟アパートの売却'
    WHEN 'ittou-mansion' THEN '一棟マンションの売却'
    WHEN 'kubun-mansion' THEN '区分マンションの売却'
    WHEN 'ittou-apartment-compare' THEN '一棟アパートの買取'
    WHEN 'ittou-mansion-compare' THEN '一棟マンションの買取'
    WHEN 'kubun-mansion-compare' THEN '区分マンションの買取'
  END
WHERE "public_slug" IN (
  'ittou-apartment', 'ittou-mansion', 'kubun-mansion',
  'ittou-apartment-compare', 'ittou-mansion-compare', 'kubun-mansion-compare'
);
