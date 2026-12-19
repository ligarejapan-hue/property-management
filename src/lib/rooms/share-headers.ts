/** 「間取り・3D」の公開リンクのファイルの応答ヘッダ(DB を読まない小さな部品=テストからも読む)。 */

/** ファイルの応答に付けるヘッダ(保存の名前は決まった名前だけ=元の名前は出さない)。 */
export function roomShareFileHeaders(contentType: string, ext: string): Record<string, string> {
  return {
    "Content-Type": contentType,
    "Content-Disposition": `inline; filename="room-file.${ext}"`,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
}
