/**
 * 件数の丸を弾ませるかの決め方(純関数・画面の動きの改善 M06)。
 * 前も今も「画面を開き終わったあと」で、前の数があって、今の数がそれより大きいときだけ bump を1つ進める。
 */
export interface CountBumpState {
  value: number | null;
  ready: boolean;
  bump: number;
}

export function nextCountBump(prev: CountBumpState, count: number | null, ready: boolean): CountBumpState {
  const grew = prev.ready && ready && prev.value !== null && count !== null && count > prev.value;
  return { value: count, ready, bump: grew ? prev.bump + 1 : prev.bump };
}
