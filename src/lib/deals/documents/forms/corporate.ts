import type { FormChoice, FormEntry, FormItem, ShowIf } from "./types";

/**
 * 属性調査書(売主・買主)の「法人の確認」と「実質的支配者の確認」の欄(犯罪収益移転防止法の取引時確認・2026-12-07 発注者)。
 * 法人を選んだときだけ出す(個人・未選択では出さない=値は発行のときに空にする)。
 * 欄と言葉は次と突き合わせた(国交省の指定の資料 002004569.pdf は 2026-12-07 時点で 404):
 * - 国土交通省「犯罪収益移転防止法の概要について」令和8年4月(002005320.pdf)P5〜P12
 * - 不動産業の連絡協議会の参考様式「確認記録」法人用(2026.01)・「顧客カード」法人用
 */
const NOT_APPLY: FormChoice[] = [{ value: "no", label: "あたらない" }, { value: "yes", label: "あたる" }];

/** 実質的支配者を書ける人数(4人目からは注意事項の欄に書く)。 */
export const BENEFICIAL_OWNER_SLOTS = 3;

/** 判定の順番の説明(欄の下に小さく出す)。参考様式の言葉に合わせる。 */
export const BENEFICIAL_OWNER_HINT = [
  "【判定の順番】上場会社・国・地方公共団体等にあたるときは、実質的支配者・取引の目的・事業の内容の確認は要りません(実際に取引を担当する人の本人確認と、取引の権限の確認を行います)。",
  "◆資本多数決の法人(株式会社・投資法人・特定目的会社など): ①議決権の総数の25%超を直接・間接に持つ個人(50%超を持つ個人がいれば、その人だけ) → ①がいなければ ②出資・融資・取引その他の関係を通じて事業活動に支配的な影響力を持つ個人 → ①・②がいなければ ③法人を代表し、その業務を執行する個人。",
  "◆それ以外の法人(一般社団・財団法人、学校法人、宗教法人、医療法人、社会福祉法人、特定非営利活動法人、持分会社〔合名・合資・合同会社〕など): ①法人の収益総額の25%超の配当を受ける個人、又は ②出資・融資・取引その他の関係を通じて事業活動に支配的な影響力を持つ個人(①と②はどちらもあたりえます) → ①・②がいなければ ③法人を代表し、その業務を執行する個人。",
  "25%は直接・間接に持つ分を合わせて数えます。事業経営を実質的に支配する意思又は能力を持たないことが明らかな人は除きます。あたる人が複数いるときは全員を書きます。",
  "確かめ方は、代表者等からの申告(口頭・メール・FAX・書面)です。ハイリスク取引(なりすまし・偽りの疑い・特定国等に居住/所在・外国PEPs)にあたるときは、株主名簿・有価証券報告書などの書類で確かめ、200万円を超えるときは資産・収入の状況も書類で確かめます。",
];

/**
 * 法人の欄。typeKey = 個人・法人の項目の鍵(売主 sellerType・買主 buyerType)・no = 区切りの番号の始まり。
 * 取引の目的はここに出さない(売主は「売却の理由」、買主は「購入の目的」を別の区切りで聞く)。
 */
export function corporateEntries(typeKey: string, no: number): FormEntry[] {
  const corp: ShowIf = { key: typeKey, value: "corporation" };
  const only = <T extends FormEntry>(e: T, more: ShowIf[] = []): T => ({ ...e, showIf: [corp, ...more] });
  const owner = (n: number): FormItem[] => [
    only({
      kind: "item", key: `bo${n}Reason`, label: `実質的支配者${n}`, name: `実質的支配者${n} 該当する理由`,
      choices: [
        { value: "votes", label: "①議決権の25%超(それ以外の法人は収益総額の25%超の配当)" },
        { value: "influence", label: "②支配的な影響力" },
        { value: "representative", label: "③代表して業務を執行" },
      ],
      fields: [
        { key: `bo${n}Kana`, label: "フリガナ", max: 100 },
        { key: `bo${n}Name`, label: "氏名", max: 100 },
        { key: `bo${n}Address`, label: "住居", max: 300 },
        { key: `bo${n}Birth`, label: "生年月日", max: 50 },
        { key: `bo${n}Relation`, label: "法人との関係", max: 100 },
      ],
    }),
    only({
      kind: "item", key: `bo${n}Peps`, label: "外国PEPs", name: `実質的支配者${n} 外国PEPs`, sub: true,
      choices: [
        { value: "no", label: "あたらない" }, { value: "current", label: "現在、外国政府等で重要な地位にある" },
        { value: "past", label: "過去にあった" }, { value: "family", label: "その家族" },
      ],
    }),
  ];
  return [
    only({ kind: "section", title: `${no}. 法人の確認(犯罪収益移転防止法の取引時確認)` }),
    only({
      kind: "item", key: "corpBusiness", label: "事業の内容",
      choices: [
        { value: "realEstate", label: "不動産業" }, { value: "construction", label: "建設業" }, { value: "manufacturing", label: "製造業" },
        { value: "service", label: "サービス業" }, { value: "transport", label: "運輸業" }, { value: "trade", label: "卸売/小売業" },
        { value: "finance", label: "金融/保険業" }, { value: "other", label: "その他" },
      ],
      fields: [{ key: "corpBusinessOther", label: "その他の内容", max: 200 }],
    }),
    only({
      kind: "item", key: "corpBusinessDocs", label: "事業の内容を確かめた書類", multiple: true,
      choices: [
        { value: "articles", label: "定款" }, { value: "registry", label: "登記事項証明書" }, { value: "statutory", label: "法令に基づき法人が作成した書類" },
        { value: "official", label: "官公庁発行書類" }, { value: "other", label: "その他" },
      ],
      fields: [{ key: "corpBusinessDocsOther", label: "その他の書類", max: 200 }],
    }),
    only({
      kind: "item", key: "corpRep", label: "取引の担当者",
      choices: [{ value: "representative", label: "代表者" }, { value: "staff", label: "取引担当者" }, { value: "agent", label: "代理人" }],
      fields: [{ key: "corpRepTitle", label: "所属・役職", max: 100 }, { key: "corpRepName", label: "氏名", max: 100 }],
    }),
    only({
      kind: "item", key: "corpAuthority", label: "取引の権限の確かめ方", multiple: true,
      choices: [
        { value: "registeredOfficer", label: "法人を代表する権限のある役員として登記されている" },
        { value: "letter", label: "委任状など、法人のために取引をしていることを示す書面" },
        { value: "phone", label: "本店・営業所などへの電話などで確かめた" },
        { value: "known", label: "法人との関係を知っているなどで明らか" },
      ],
    }),
    only({ kind: "section", title: `${no + 1}. 実質的支配者の確認(法人のとき)` }),
    only({
      kind: "item", key: "boExempt", label: "上場会社・国・地方公共団体等", choices: NOT_APPLY,
      note: { when: "yes", text: "実質的支配者・取引の目的・事業の内容の確認は要りません。実際に取引を担当する人の本人確認と、取引の権限の確認を行います。" },
    }),
    only({
      kind: "item", key: "boCorpKind", label: "法人の種類",
      choices: [
        { value: "capitalMajority", label: "資本多数決の法人(株式会社など)" },
        { value: "other", label: "それ以外の法人(一般社団・財団、学校、医療、合同会社など)" },
      ],
    }),
    ...Array.from({ length: BENEFICIAL_OWNER_SLOTS }, (_, i) => owner(i + 1)).flat(),
    only({ kind: "item", key: "boDeclarant", label: "申告した人", fields: [{ key: "boDeclarantTitle", label: "役職", max: 100 }, { key: "boDeclarantName", label: "氏名", max: 100 }] }),
    only({
      kind: "item", key: "boMethod", label: "確認した日・方法", multiple: true,
      choices: [
        { value: "oral", label: "申告(口頭)" }, { value: "email", label: "申告(メール)" }, { value: "fax", label: "申告(FAX)" },
        { value: "paper", label: "申告(書面)" }, { value: "document", label: "書類" },
      ],
      fields: [{ key: "boConfirmedOn", label: "確認した日", max: 50 }, { key: "boMethodDocs", label: "確認した書類", max: 200 }],
    }),
    only({
      kind: "item", key: "highRisk", label: "ハイリスク取引", choices: NOT_APPLY,
      note: { when: "yes", text: "株主名簿・有価証券報告書などの書類で実質的支配者を確かめます(申告だけでは足りません)。" },
    }),
    only({
      kind: "item", key: "highRiskDocs", label: "実質的支配者を確かめた書類", multiple: true,
      choices: [{ value: "shareholders", label: "株主名簿" }, { value: "securitiesReport", label: "有価証券報告書" }, { value: "other", label: "その他" }],
      fields: [{ key: "highRiskDocsOther", label: "その他の書類", max: 200 }],
    }, [{ key: "highRisk", value: "yes" }]),
    only({
      kind: "item", key: "assets", label: "資産・収入の状況(200万円を超えるとき)", multiple: true,
      choices: [
        { value: "balanceSheet", label: "貸借対照表" }, { value: "incomeStatement", label: "損益計算書" }, { value: "taxReturn", label: "確定申告書" },
        { value: "deposit", label: "預貯金通帳" }, { value: "other", label: "その他" },
      ],
      fields: [{ key: "assetsOn", label: "確認した日", max: 50 }, { key: "assetsDetail", label: "確かめた内容", max: 300 }],
    }, [{ key: "highRisk", value: "yes" }]),
    only({ kind: "item", key: "boGuide", label: "判定の順番", hint: BENEFICIAL_OWNER_HINT }),
  ];
}

/** 実質的支配者の氏名など、個人情報にあたる欄の鍵(テストで「個人のときは残らない」を確かめる)。 */
export const BENEFICIAL_OWNER_PII_KEYS = Array.from({ length: BENEFICIAL_OWNER_SLOTS }, (_, i) => i + 1)
  .flatMap((n) => [`bo${n}Kana`, `bo${n}Name`, `bo${n}Address`, `bo${n}Birth`, `bo${n}Relation`]);
