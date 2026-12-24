/**
 * 画面の動きの改善 P7(M61): 写真の向きを直して新しいファイルになったとき、もう作ってある販売図面の
 * 同じ写真を新しいほうへ書き換える(2026-12-24 発注者承認)。純関数。
 *
 * - 図面の image 要素の src が「古いファイル」を指していたら、新しいファイルの URL に替える。
 * - 比べるのは保存名(key)の完全一致だけ(書き方の違う URL でも同じファイルなら替える)。
 * - それ以外の中身は触らない。替えるものが無ければ changed=false(図面を保存し直さない)。
 */
export function replaceDocumentImageSrc(
  document: unknown,
  replacements: ReadonlyMap<string, string>,
  keyFromUrl: (url: string) => string | null,
): { changed: boolean; document: unknown } {
  if (!document || typeof document !== "object" || Array.isArray(document)) return { changed: false, document };
  const elements = (document as { elements?: unknown }).elements;
  if (!Array.isArray(elements)) return { changed: false, document };
  let changed = false;
  const next = elements.map((el) => {
    if (!el || typeof el !== "object") return el;
    const e = el as { type?: unknown; src?: unknown };
    if (e.type !== "image" || typeof e.src !== "string" || e.src.startsWith("data:")) return el;
    const key = keyFromUrl(e.src);
    const to = key ? replacements.get(key) : undefined;
    if (!to || to === e.src) return el;
    changed = true;
    return { ...(el as object), src: to };
  });
  return changed ? { changed, document: { ...(document as object), elements: next } } : { changed, document };
}
