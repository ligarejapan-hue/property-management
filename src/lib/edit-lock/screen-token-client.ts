/**
 * 画面の合言葉(仕様 6.1)。**タブ1枚 = 合言葉1つ**。
 *
 * ⚠**`"use client"` は付けない**(横断レビュー M2)。このモジュールは repo で唯一の
 *   `src/lib` 配下の client 専用モジュールで、4,500行の共有 `api-client.ts` が
 *   `editLockHeaders`/`getScreenToken` を**値として** import している。将来
 *   route handler が api-client から何か1つ引いた瞬間に「Attempted to call … from
 *   the server」で落ちる潜在の穴になる。ここには JSX も hook も無く、ブラウザAPIは
 *   すべて `ScreenTokenEnv`+try/catch の向こう(`DOCUMENT_ID` の
 *   `crypto.randomUUID()` は Node/Edge でも動く)なので、ディレクティブは不要。
 *   ⚠実際に使うのは client component からだけ(呼び出し元が `"use client"`)。
 *
 * - `sessionStorage["edit-screen-token"]` に置く。読み書きは try/catch(プライベート
 *   モード等で例外になる)。使えない場合はこのページの間だけメモリに持つ
 *   (再読み込みで別の画面扱い=自分の鍵に最大5分締め出される。まれなので許容)。
 * - ⚠**タブの複製で合言葉まで複製される**(@codex R1 P2)。「タブを複製」や
 *   `target=_blank` は元のタブの sessionStorage を写して始まるため、読むだけだと
 *   2枚が同じ保持者になり D6(自分の別タブも待つ)が破れる。開いたときに
 *   `BroadcastChannel("edit-screen")` で「この合言葉を使っているタブは居ますか」と
 *   問い合わせ、**300ms以内に同じ合言葉を名乗る返事があれば作り直す**。
 *   再読み込みは元のタブが消えてから読み込むので返事は来ない=同じ合言葉を保つ。
 *
 * ⚠**このリポジトリは jsdom を使わない方針**(既存の `.test.tsx` は
 *   `renderToStaticMarkup` 一本槍、`@vitest-environment jsdom` は他に無い)。
 *   そのためブラウザ依存(sessionStorage・BroadcastChannel・crypto.randomUUID)は
 *   すべて `ScreenTokenEnv` の向こう側に置き、テストは node のままフェイクの
 *   env を注入して検証する(`setScreenTokenEnvForTest`)。
 */
import { EDIT_SCREEN_HEADER, EDIT_LOCK_HEADER } from "./header-names";

const KEY = "edit-screen-token";
const CHANNEL = "edit-screen";
/** 複製の問い合わせの待ち時間(仕様 6.1)。 */
export const SCREEN_TOKEN_PROBE_MS = 300;

/** `BroadcastChannel` を薄く覆う形。実装(生の Event)をこのモジュールの外に漏らさない。 */
export interface ScreenTokenChannel {
  postMessage(data: unknown): void;
  onMessage(handler: (data: unknown) => void): void;
  close(): void;
}

/** このモジュールがブラウザに求めるものすべて。テストではフェイクに差し替える。 */
export interface ScreenTokenEnv {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /** BroadcastChannel の無い環境では null を返す。 */
  openChannel(name: string): ScreenTokenChannel | null;
  newId(): string;
}

function fallbackUuid(): string {
  // 古い環境向けの退避。uuid の形は保つ(窓口が uuid を要求するのは lockId だけだが揃える)。
  const h = () => Math.floor(Math.random() * 16).toString(16);
  return `${Array.from({ length: 8 }, h).join("")}-${Array.from({ length: 4 }, h).join("")}-4${Array.from({ length: 3 }, h).join("")}-8${Array.from({ length: 3 }, h).join("")}-${Array.from({ length: 12 }, h).join("")}`;
}

function randomUuid(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return fallbackUuid();
  }
}

/**
 * この「文書」(タブ・ウィンドウ)の識別子(branch review・Task 6 fix round 1)。
 *
 * ⚠**モジュールを読み込んだときに1回だけ**採番する(`ScreenTokenEnv` 越しではない
 *   =テストで差し替えない・複製タブは自分の JS モジュールインスタンスを別に読み込む
 *   ため、この値も自然に変わる)。
 * ⚠**なぜ要るか**: `answerScreenTokenProbes()` は「有効な間ずっと」問い合わせに答え続ける。
 *   このリポジトリでは Task 6 が所有者カードごとに `useEditLock` を積むため、1つの
 *   物件詳細タブの中に answerer が何本も立つ。`BroadcastChannel` は**同じ文書内の
 *   別チャンネルにも配信する**ため、物件の編集ウィンドウが `ensureUniqueScreenToken()`
 *   で「複製タブですか」と問い合わせると、同じタブの所有者カードが自分の answerer
 *   から `i-have` を返してしまい、**自分自身を複製タブと誤認して合言葉を作り直す**
 *   (そのカードが既に鍵を持っていれば、以後の合図・解放が古い合言葉のまま送られ、
 *   猶予時間の分だけ自分の記録を編集できなくなる)。
 * ⚠対策: `who-has`/`i-have` の両方にこの文書IDを載せ、**自分の文書IDと一致する
 *   `i-have` は複製の証拠として扱わない**(本物の複製タブは別モジュールインスタンス
 *   =別の文書IDで答えるので、そちらは従来どおり複製と判定される)。
 */
const DOCUMENT_ID = randomUuid();

/** 本物のブラウザに向けた既定の env。 */
const browserEnv: ScreenTokenEnv = {
  getItem(key) {
    return sessionStorage.getItem(key);
  },
  setItem(key, value) {
    sessionStorage.setItem(key, value);
  },
  openChannel(name) {
    const Ctor = globalThis.BroadcastChannel;
    if (typeof Ctor !== "function") return null;
    let channel: BroadcastChannel;
    try {
      channel = new Ctor(name);
    } catch {
      // review Minor 2: コンストラクタが投げる環境もある。他の「使えない」経路と
      // 同じく null を返して問い合わせを省略する側に倒す。
      return null;
    }
    return {
      postMessage: (data) => channel.postMessage(data),
      onMessage: (handler) => {
        channel.onmessage = (e: MessageEvent) => handler(e.data);
      },
      close: () => channel.close(),
    };
  },
  newId: randomUuid,
};

let currentEnv: ScreenTokenEnv = browserEnv;

/** テスト用。`null` を渡すと本物(browser)の env に戻す。 */
export function setScreenTokenEnvForTest(env: ScreenTokenEnv | null): void {
  currentEnv = env ?? browserEnv;
}

let memoryToken: string | null = null;

function read(): string | null {
  try {
    return currentEnv.getItem(KEY);
  } catch {
    return null;
  }
}

function write(token: string): void {
  try {
    currentEnv.setItem(KEY, token);
  } catch {
    /* 使えない環境ではメモリのみ */
  }
}

/**
 * 今の合言葉を返す(無ければ採番して保存する)。同期。
 *
 * ⚠**この画面(文書)で一度決めた合言葉は、画面が開いている間ずっと使い続ける**
 *   (2026-12-12 実機確認)。保存場所(sessionStorage)を読むのは最初の1回だけ。
 *   同じタブの中の iframe は sessionStorage を親の画面と**共有**する(複製タブと違って
 *   写しではない)。iframe が開くと `ensureUniqueScreenToken()` が親の返事を受けて
 *   「複製」と判定し、新しい合言葉を共有の保存場所に書く。以前は毎回保存場所を先に
 *   読んでいたため、親の画面の合言葉までその新しい値にすり替わり、合図・保存・解放が
 *   すべて「別の画面」扱いで断られた(保存できない・キャンセルしても自分の鍵が残る)。
 * ⚠保存場所が自分の値と違っていたら、自分の値を書き戻す。iframe が閉じたあとに
 *   この画面を再読み込みしても、同じ合言葉(=自分の鍵)を引き継げるようにするため。
 */
export function getScreenToken(): string {
  if (memoryToken) {
    if (read() !== memoryToken) write(memoryToken);
    return memoryToken;
  }
  const stored = read();
  if (stored) {
    memoryToken = stored;
    return stored;
  }
  const token = currentEnv.newId();
  memoryToken = token;
  write(token);
  return token;
}

/**
 * 複製のタブでないことを確かめた合言葉を返す。**編集を押せるようにする前に1回呼ぶ**。
 * `openChannel` が `null` を返す環境では問い合わせを省略する(複製の判別はできない=
 * まれなので許容し、版番号の守りに任せる)。
 */
export async function ensureUniqueScreenToken(): Promise<string> {
  const token = getScreenToken();
  const channel = currentEnv.openChannel(CHANNEL);
  if (!channel) return token;

  const duplicated = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), SCREEN_TOKEN_PROBE_MS);
    channel.onMessage((data) => {
      const msg = data as { type?: string; token?: string; docId?: string } | null;
      // ⚠自分の文書からの返事(=同じタブの別の answerer。所有者カードが何枚も
      //   answerScreenTokenProbes() を張っている・Task 6 fix round 1)は複製の
      //   証拠として扱わない。本物の複製タブは別モジュールインスタンス=別の
      //   docId で答えるので、そちらは従来どおり複製と判定する。
      if (msg?.type === "i-have" && msg.token === token && msg.docId !== DOCUMENT_ID) {
        clearTimeout(timer);
        resolve(true);
      }
    });
    channel.postMessage({ type: "who-has", token, docId: DOCUMENT_ID });
  });
  channel.close();

  if (!duplicated) return token;
  const fresh = currentEnv.newId();
  memoryToken = fresh;
  write(fresh);
  return fresh;
}

/** 他のタブからの問い合わせに答え続ける。hook の mount 中だけ張る。 */
export function answerScreenTokenProbes(): () => void {
  const channel = currentEnv.openChannel(CHANNEL);
  if (!channel) return () => {};
  channel.onMessage((data) => {
    const msg = data as { type?: string; token?: string; docId?: string } | null;
    if (msg?.type === "who-has" && msg.token === getScreenToken()) {
      // ⚠自分の文書IDも載せる(Task 6 fix round 1)。受け取る側
      //   (ensureUniqueScreenToken)が「これは自分自身からの返事だ」と
      //   見分けられるようにするため。
      channel.postMessage({ type: "i-have", token: msg.token, docId: DOCUMENT_ID });
    }
  });
  return () => channel.close();
}

/** テスト用。モジュールが抱えているメモリ上の合言葉を捨てる。 */
export function resetScreenTokenForTest(): void {
  memoryToken = null;
}

/** 保存の入口が付けるヘッダ。⚠**6つの入口すべてがこれを通す**(走査テストで固定)。 */
export function editLockHeaders(lockId?: string | null): Record<string, string> {
  const headers: Record<string, string> = { [EDIT_SCREEN_HEADER]: getScreenToken() };
  if (lockId) headers[EDIT_LOCK_HEADER] = lockId;
  return headers;
}
