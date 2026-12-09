import type { PhotoShareState } from "./constants";

/** 写真タブの「共有リンク」の1行(画面とサーバーで共有する形)。 */
export interface PhotoShareView {
  id: string;
  title: string | null;
  memo: string | null;
  photoCount: number;
  expiresAt: string;
  /** 期限の日(日本時間の YYYY-MM-DD)。 */
  expiresOn: string;
  state: PhotoShareState;
  viewCount: number;
  downloadCount: number;
  createdByName: string | null;
  createdAt: string;
  /** リンクを扱える人(物件の編集)にだけ返す。使えないリンク・設定が無いときは null。 */
  url: string | null;
  /** LINE・メールに貼る案内文。url と同じ条件。 */
  message: string | null;
}

export interface PhotoSharesResponse {
  shares: PhotoShareView[];
  /** リンクを作る・延ばす・無効にする・作り直すができるか。 */
  canManage: boolean;
  /** 署名の鍵と公開の URL が設定済みか(無ければ作れない)。 */
  configured: boolean;
}

export interface PhotoShareCreateResult {
  share: PhotoShareView;
  /** 位置情報を外せなかったなどで、入れられなかった写真の数。 */
  skipped: number;
}
