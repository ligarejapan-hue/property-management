/**
 * API トークンの上限(画面とサーバーで同じ値を使う。node:crypto を読まないので画面からも読める)。
 */

/** 名前の長さの上限(設定画面の欄)。 */
export const API_TOKEN_NAME_MAX = 40;
/** 1人が同時に使えるトークンの数(無効にしたものは数えない)。 */
export const MAX_ACTIVE_API_TOKENS_PER_USER = 5;
