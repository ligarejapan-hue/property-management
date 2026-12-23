"use client";

import { useEffect, useState } from "react";
import { fetchSimilarProperties, type SimilarProperty } from "@/lib/api-client";
import { isSimilarSearchable } from "@/lib/properties/similar-properties";

/** 打ち終わってから探すまでの待ち時間。 */
export const SIMILAR_PROPERTY_DEBOUNCE_MS = 500;

function describe(p: SimilarProperty): string {
  return [p.address, p.lotNumber ? `地番 ${p.lotNumber}` : null, p.buildingName, p.roomNo]
    .filter((s): s is string => typeof s === "string" && s.trim() !== "")
    .join("　");
}

/**
 * 物件の新規登録で、住所(+地番・部屋番号)が同じ物件がすでにあれば知らせる(画面の動きの改善 M65・2026-12-24)。
 * - 知らせるだけで登録は止めない(同じ番地に別の物件があることもある)。
 * - 打ち終わって 0.5 秒たってから・6文字以上のときだけ探す。古い問い合わせは打ち切る。
 * - 探すのに失敗したら何も出さない(登録は今までどおりできる)。
 * - リンクは別のタブで開く(この小窓の入力を消さない)。
 */
export function SimilarPropertiesNotice({
  address,
  lotNumber,
  roomNo,
}: {
  address: string;
  lotNumber: string;
  roomNo: string | null;
}) {
  const [found, setFound] = useState<{ key: string; items: SimilarProperty[] } | null>(null);
  const key = JSON.stringify([address.trim(), lotNumber.trim(), roomNo?.trim() ?? ""]);
  const searchable = isSimilarSearchable(address);

  useEffect(() => {
    if (!searchable) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetchSimilarProperties(
        { address: address.trim(), lotNumber: lotNumber.trim() || null, roomNo: roomNo?.trim() || null },
        ctrl.signal,
      )
        .then((res) => {
          if (!ctrl.signal.aborted) setFound({ key, items: res.data });
        })
        .catch(() => {
          // 失敗したら知らせない(登録の邪魔をしない)。
        });
    }, SIMILAR_PROPERTY_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [key, searchable, address, lotNumber, roomNo]);

  // 打ち直した直後は、前の住所の結果を出さない(今の入力の結果だけ)。
  const items = searchable && found?.key === key ? found.items : [];
  if (items.length === 0) return null;
  return (
    <div
      role="status"
      data-similar-properties
      className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
    >
      <p className="font-medium">似た物件がすでにあります（このまま登録もできます）</p>
      <ul className="mt-1 space-y-0.5">
        {items.map((p) => (
          <li key={p.id}>
            <a
              href={`/properties/${p.id}`}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2 hover:text-amber-700 dark:hover:text-amber-100"
            >
              {describe(p)}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
