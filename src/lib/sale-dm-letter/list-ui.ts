import { dmSecondLetterDemotedText } from "@/lib/dm-batch/exclusion-notice";

export const dmUndeliverableBadgeLabel = "宛先不明";

export function isDmUndeliverable(
  dmUndeliverableAt: string | null | undefined,
): boolean {
  return typeof dmUndeliverableAt === "string" && dmUndeliverableAt.length > 0;
}

type PermissionLike = { resource: string; action: string; granted: boolean };

// 売却DM作成の表示可否。csv_export + csv_export_personal + owner の read に加え、
// 有料AI生成の専用権限 sale_dm:generate(action=generate)も要求する。
// これが無いと作成ボタンを押しても server(campaigns POST)が 403 にするため、UI でも非表示にし
// 「押せるのに実行できない」操作を見せない。permissions=null(未取得・取得失敗)は fail-safe で false。
export function canCreateSaleDm(perms: PermissionLike[] | null): boolean {
  if (!perms) return false;
  const has = (resource: string) =>
    perms.some((p) => p.resource === resource && p.action === "read" && p.granted);
  // ⚠AI直結は廃止したので sale_dm:generate は要求しない（設計 §2.5）。
  //   このゲートの根拠は「課金 + PIIの外部送信」で、外部AI方式はどちらも無い。
  // 書き込み門(設計 §2.5・PR-D1)。作成 API は property:write を要求するようになったため、
  // ここでも要求しないと「押せるのに 403」のボタンを見せることになる。
  const canWrite = perms.some((p) => p.resource === "property" && p.action === "write" && p.granted);
  return has("csv_export") && has("csv_export_personal") && has("owner") && canWrite;
}

type SaleDmPartialNoticeInput = {
  generated?: number;
  failed?: number;
  truncated?: boolean;
  // 選択したが対象外(所有者の住所が無い/権限外等)で作成されなかった件数。
  excluded?: number;
  // 生成中に所有者の紐づけが変わり保存されなかった通数(#364 R5)。
  skippedByUnlink?: number;
  // 拒否・宛先不明(terminal 反響)の記録があり自動で除外した宛先数(A=宛名CSVと同じ規則)。
  excludedTerminal?: number;
  // 所有者が業者(名簿・国交省の一覧)と同じ名前で自動で除外した宛先数(住所に関係なく・2026-11-09)。
  excludedAgentName?: number;
  // 所有者の名前に謄本の外字(私用領域の字)があり自動で除外した宛先数(宛名が □ になる・2026-11-11)。
  excludedGaijiName?: number;
  // 所有者の名前が自治体・国で自動で除外した宛先数(2026-11-24)。
  excludedPublicName?: number;
  // 同じ所有者あての2通目として自動で除外した宛先数(登録の新しい物件から送る・2026-11-16)と、
  // そのために DM判断を「送付不可」にした物件数。
  excludedSecondLetter?: number;
  demotedSecondLetter?: number;
  // 種類つきの発送: 本文を差し込めなかった宛先数(住所・種別が読めない物件)と、LPが未登録の種類名。
  blankBodyCount?: number;
  lpMissingScenarios?: string[];
};

// 作成API の部分生成を操作者に伝える文面。確認文は「現在の絞り込み対象を生成」と言うため、
// (a) truncated=上限超で先頭一部のみ生成 (b) failed=一部の宛先で生成失敗(本文空) を見落とさせないよう、
// 作業画面へ遷移する前に通知する。全件生成・フィールド欠落(古い/mock レスポンス)は null(通知不要)。
export function buildSaleDmPartialNotice(res: SaleDmPartialNoticeInput): string | null {
  const lines = saleDmPartialNoticeLines(res);
  if (lines.length === 0) return null;
  return `一部の宛先は完全には生成されていません:\n${lines.join("\n")}`;
}

/** 知らせの各行(発送の画面の帯でも同じ文を使う・creation-notice.ts)。 */
export function saleDmPartialNoticeLines(res: SaleDmPartialNoticeInput): string[] {
  const lines: string[] = [];
  if ((res.skippedByUnlink ?? 0) > 0) {
    lines.push(
      `${res.skippedByUnlink} 通は生成中に所有者情報が変わったため作成されませんでした(物件を確認して作り直してください)。`,
    );
  }
  if ((res.excludedTerminal ?? 0) > 0) {
    lines.push(
      `拒否・宛先不明の反響が付いた ${res.excludedTerminal} 件の宛先は自動で除外しました(その方が別の物件で断られた記録も含みます)。`,
    );
  }
  if ((res.excludedAgentName ?? 0) > 0) {
    lines.push(
      `所有者が業者(業者の名簿・国交省の業者一覧)と同じ名前の ${res.excludedAgentName} 件の宛先は自動で除外しました。`,
    );
  }
  if ((res.excludedPublicName ?? 0) > 0) {
    lines.push(`所有者が自治体・国の ${res.excludedPublicName} 件の宛先は自動で除外しました。`);
  }
  if ((res.excludedGaijiName ?? 0) > 0) {
    lines.push(
      `所有者の名前か住所に読めない字(外字)がある ${res.excludedGaijiName} 件の宛先は自動で除外しました(宛名が正しく出せないため。所有者の名前か住所を直すと送れます)。`,
    );
  }
  if ((res.excludedSecondLetter ?? 0) > 0) {
    lines.push(
      `同じ所有者が登録の新しい別の物件を「送付可」でお持ちの ${res.excludedSecondLetter} 件の宛先は自動で除外しました(手紙は新しい物件から送ります)。`,
    );
  }
  const demoted = dmSecondLetterDemotedText(res.demotedSecondLetter);
  if (demoted) lines.push(demoted);
  if ((res.excluded ?? 0) > 0) {
    lines.push(
      `${res.excluded} 件は送付可でない(未判断/送付不可)・住所が無い等のため対象外で、DMは作成されませんでした。`,
    );
  }
  if (res.truncated) {
    lines.push(
      `対象が一度に生成できる上限を超えたため、先頭の ${res.generated ?? 0} 件のみ生成しました(残りは未生成です)。`,
    );
  }
  if ((res.failed ?? 0) > 0) {
    lines.push(
      `${res.failed} 件は生成に失敗し本文が空です(作業画面で再生成してください)。`,
    );
  }
  if ((res.blankBodyCount ?? 0) > 0) {
    lines.push(
      `本文を差し込めなかった宛先 ${res.blankBodyCount}件(物件の住所・種別を補ってから『差し込み』で入れ直してください)`,
    );
  }
  if ((res.lpMissingScenarios ?? []).length > 0) {
    lines.push(
      `LPが未登録の種類: ${(res.lpMissingScenarios ?? []).join("、")}(QRは会社のホームページへ転送されます)`,
    );
  }
  return lines;
}
