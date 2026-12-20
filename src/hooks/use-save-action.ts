"use client";

/**
 * 画面の動きの改善 P1a(M01): 保存・発行ボタンの「保存中→保存しました」。
 * 判断は src/lib/ui/save-action.ts。ここは React の状態へつなぐだけ。
 *
 * 使い方:
 *   const save = useSaveAction();
 *   <Button onClick={() => save.run(async () => { ...; return true; })}
 *     loading={save.state === "saving"} loadingLabel="保存中"
 *     done={save.state === "done"} doneLabel="保存しました">保存</Button>
 *
 * ⚠作るのは effect の中(開発時の StrictMode は取り付け→外す→取り付けを行うので、
 *   描画中に1回だけ作ると、外したときに止めた守りが2回目の取り付けで使えなくなる)。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createSaveAction, type SaveActionController, type SaveActionState } from "@/lib/ui/save-action";
import { MOTION_MS } from "@/lib/ui/motion";

export function useSaveAction(): {
  state: SaveActionState;
  run: SaveActionController["run"];
} {
  const [state, setState] = useState<SaveActionState>("idle");
  const ref = useRef<SaveActionController | null>(null);
  useEffect(() => {
    const c = createSaveAction({ onState: setState, doneMs: MOTION_MS.doneLife });
    ref.current = c;
    return () => {
      c.dispose();
      if (ref.current === c) ref.current = null;
    };
  }, []);
  const run = useCallback<SaveActionController["run"]>(
    (fn) => (ref.current ? ref.current.run(fn) : Promise.resolve(false)),
    [],
  );
  return { state, run };
}
