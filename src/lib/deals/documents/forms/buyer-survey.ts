import type { FormChoice, FormDef } from "./types";
import { corporateEntries } from "./corporate";

/**
 * 買主属性調査書(社内用)の項目の表(2026-12-07 発注者)。売主属性調査書を下敷きに、買主に合うものだけ。
 * 職業・取引の目的の選択肢は国交省「犯罪収益移転防止法の概要について」(令和8年4月)P5 の参考例から。
 * 非居住者の項目は入れない(発注者決定 2026-12-07)。
 */
const YN: FormChoice[] = [{ value: "no", label: "無" }, { value: "yes", label: "有" }];
const DONE: FormChoice[] = [{ value: "done", label: "済" }, { value: "notYet", label: "未" }];

export const BUYER_SURVEY_FORM: FormDef = {
  key: "buyer_survey",
  entries: [
    { kind: "section", title: "1. 買主のこと" },
    { kind: "item", key: "buyerType", label: "個人・法人", choices: [{ value: "individual", label: "個人" }, { value: "corporation", label: "法人" }] },
    { kind: "item", key: "coOwners", label: "共有者", choices: YN },
    { kind: "item", key: "capacity", label: "破産・成年後見・入院など、本人の意思確認が要る事情", choices: YN, fields: [{ key: "capacityDetail", label: "内容", max: 200 }] },
    { kind: "item", key: "byAgent", label: "代理人による契約(委任状)", choices: YN, fields: [{ key: "agentName", label: "代理人", max: 100 }] },
    {
      kind: "item", key: "occupation", label: "職業", showIf: [{ key: "buyerType", value: "individual" }],
      choices: [
        { value: "officer", label: "会社役員/団体役員" }, { value: "employee", label: "会社員/団体職員" }, { value: "publicServant", label: "公務員" },
        { value: "selfEmployed", label: "自営業" }, { value: "unemployed", label: "無職" }, { value: "other", label: "その他" },
      ],
      fields: [{ key: "occupationOther", label: "その他の内容", max: 200 }],
    },
    { kind: "section", title: "2. 確認したこと" },
    { kind: "item", key: "idCheck", label: "本人確認書類の確認", choices: DONE, fields: [{ key: "idCheckDocs", label: "確認した書類", max: 200 }] },
    {
      kind: "item", key: "antisocialCheck", label: "反社会的勢力でないことの確認", choices: DONE,
      fields: [{ key: "antisocialBy", label: "確認した人", max: 100 }, { key: "antisocialOn", label: "確認した日", max: 50 }],
    },
    { kind: "section", title: "3. 購入の目的と資金" },
    {
      kind: "item", key: "purpose", label: "取引の目的",
      choices: [
        { value: "residence", label: "居住用" }, { value: "secondHouse", label: "セカンドハウス" }, { value: "business", label: "事業用(自社・店舗)" },
        { value: "companyHousing", label: "社宅用" }, { value: "investment", label: "投資用" }, { value: "resale", label: "転売用" }, { value: "other", label: "その他" },
      ],
      fields: [{ key: "purposeOther", label: "その他の内容", max: 200 }],
    },
    {
      kind: "item", key: "funds", label: "資金の出どころ", multiple: true,
      choices: [{ value: "own", label: "自己資金" }, { value: "loan", label: "ローン" }, { value: "familyAid", label: "親族からの援助" }, { value: "other", label: "その他" }],
      fields: [{ key: "fundsLoanBank", label: "ローンの金融機関", max: 100 }, { key: "fundsOther", label: "その他の内容", max: 200 }],
    },
    { kind: "item", key: "loanPreApproval", label: "ローンの事前審査", choices: [{ value: "done", label: "済" }, { value: "notYet", label: "未" }, { value: "noLoan", label: "ローンなし" }] },
    { kind: "item", key: "loanContingency", label: "ローン特約", choices: YN },
    {
      kind: "item", key: "payMethod", label: "代金の支払いの方法", multiple: true,
      choices: [{ value: "transfer", label: "振込" }, { value: "cashierCheck", label: "預金小切手" }, { value: "cash", label: "現金" }, { value: "other", label: "その他" }],
      fields: [{ key: "payMethodOther", label: "その他の内容", max: 200 }],
    },
    { kind: "section", title: "4. 購入後のこと" },
    { kind: "item", key: "afterPurchase", label: "使い方の予定・入居の時期", fields: [{ key: "afterUse", label: "使い方の予定", max: 200 }, { key: "moveInWhen", label: "入居の時期", max: 50 }] },
    { kind: "section", title: "5. 注意事項" },
    { kind: "item", key: "remarks", label: "注意事項", fields: [{ key: "remarksText", label: "内容", max: 1000, lines: 4 }] },
    // 法人のときだけ。
    ...corporateEntries("buyerType", 6),
  ],
};
