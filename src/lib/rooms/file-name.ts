/**
 * 送られてきたファイル名を、保存用に整える(フォルダの部分・制御文字を取る・長さを切る)。
 * 空になったら fallback。純関数。
 */
export function safeUploadFileName(raw: string, fallback: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  const chars = [...cleaned];
  return chars.length === 0 ? fallback : chars.slice(-120).join("");
}
