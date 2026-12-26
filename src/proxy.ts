import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// 前方一致（startsWith）で公開するパス。
// "/t/" = 売却DMの宛先固有 追跡リンク(opaque token のみ・PII を含まない)。受け手(所有者)は
// 本システムの認証ユーザーではないため認証免除が必須。proxy 本体は単体テストで実行できないため、
// isPublicPath を export し sale-dm-proxy-public-path.test.ts で /t/ の公開を担保する。
// "/u/" = 売却DMの配信停止(郵送QR)。/t/ と同じく受け手(所有者)向けの公開ページ。
//   停止の書き込みは route 側の HMAC 署名検証+回数制限+Origin 検査で守る。
// "/lp-assets/" = LP用写真の公開口(設計 2026-09-08 §2.3)。publicId(32hex乱数)だけで1枚を返し、
// 一覧は取れない。どこかのLP型が参照している資産だけを返す(route 側で判定)。
// "/icons/" = ホーム画面に追加したときのアイコン(通知 段階1)。静的な画像のみ・PII なし。
// "/lp/" = 広告用の公開ページ(DMの種類ごとの公開名・設計 2026-10-20)とその申込の受け口。宛先を持たない。
//   ⚠管理画面の LPメニューは "/lp"(完全一致)=前方一致 "/lp/" には当たらない。(dashboard)/lp の下に
//   画面を増やすと公開されてしまうため、lp-public-scan.test.ts が「直下は page.tsx だけ」を守る。
// "/submit/" = お客様の書類提出(トークンの署名を route 側で検証・ログインなし)。nginx は正規表現でトークンの形だけを通す。
// "/photos/" = 物件の写真の共有リンク(2026-12-09・トークンの署名を route 側で検証・ログインなし)。nginx は正規表現でトークンの形だけを通す。
// "/rooms/" = 「間取り・3D」の公開リンク(2026-12-19・トークンの署名を page / route 側で検証・ログインなし)。nginx は正規表現でトークンの形だけを通す。
//   ⚠src/app/rooms の下に社内の画面を置かない(前方一致で公開される・rooms-public-scan.test.ts が守る)。
const PUBLIC_PATHS = ["/login", "/api/auth", "/_next", "/favicon.ico", "/uploads", "/t/", "/u/", "/lp-assets/", "/icons/", "/lp/", "/submit/", "/photos/", "/rooms/"];

// 完全一致で公開するパス。前方一致（startsWith）だと /api/health-xxx 等まで認証免除が
// 広がってしまうため、必要最小の範囲（完全一致）でのみ公開する。
// - /api/health: 死活確認の公開エンドポイント。
// - /api/attachments/cleanup-run: cron 駆動の添付お掃除。人間 auth は持たず、
//   ルート側の x-cleanup-secret で保護する（secret 未設定なら 503 で dormant）。
//   ここで素通しできないと、合言葉付きの cron 呼び出しも /login へ redirect され実行されない。
// - /api/field-survey/sessions/auto-end-run: cron 駆動の巡回自動終了（無操作1時間）。
//   同上（x-auto-end-secret で保護・未設定なら 503 dormant）。
// - /sw.js・/manifest.webmanifest: 通知 段階1 の静的ファイル（下記）。
const PUBLIC_EXACT_PATHS = [
  "/api/health",
  "/api/attachments/cleanup-run",
  "/api/field-survey/sessions/auto-end-run",
  // 通知 段階4b: Web プッシュの送信(timer 駆動)。x-push-run-secret で保護・未設定なら 503 で休眠。
  "/api/notifications/push-run",
  // 国交省の業者一覧を集める口(timer 用・合言葉で守る・未設定なら 503)。
  "/api/agent-registry/crawl-run",
  // マンション名簿の読み込み(手で1回叩く・合言葉で守る・未設定なら 503)。
  "/api/mansion-catalog/load-run",
  // Google ドライブの見回り(timer 用・x-drive-sync-secret で守る・未設定なら 503 で休眠)。
  "/api/drive/sync-run",
  // 追客メールの送信(timer 用・x-lead-followup-run-secret で守る・未設定なら 503 で休眠)。
  "/api/lead-followup/run",
  // iPhone のショートカットから間取り図を送る(2026-12-25)。ログインの cookie は無い=route 側で
  // API トークン(Authorization: Bearer)を必ず確かめる(resolveApiTokenSession)。トークンが無ければ 401。
  // ⚠受け取る PDF は 8MB まで=門番の先読み(10MB)の内側(src/lib/rooms/shortcut.ts)。
  "/api/shortcut/properties",
  "/api/shortcut/floorplans",
  // 3D を送るショートカット(2026-12-25): 部屋の一覧。3D を受け取る口(/api/shortcut/models)は、本文が
  // 大きい(300MB まで)ので、下の LARGE_UPLOAD_API_PATTERN で proxy そのものから外してある。
  "/api/shortcut/rooms",
  // 通知 段階1: Service Worker とホーム画面追加の設定。ログイン画面(未ログイン)でも
  // 読む必要がある(共用 PC の通知の後片付け・iPhone のホーム画面追加)。中身は静的・PII なし。
  "/sw.js",
  "/manifest.webmanifest",
  // 検索に載せる公開LP(2026-12-07): 一覧と巡回の案内。中身は公開してよい LP の URL だけ・PII なし。
  "/sitemap.xml",
  "/robots.txt",
];

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT_PATHS.includes(pathname)) return true;
  return PUBLIC_PATHS.some((p) => pathname.startsWith(p));
}

export default async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Mock mode: skip all auth checks
  if (process.env.NEXT_PUBLIC_USE_MOCK === "true") {
    return NextResponse.next();
  }

  // Allow public paths
  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  // Edge-compatible session check: look for the session token cookie
  // NextAuth v5 JWT strategy stores session in this cookie
  const sessionToken =
    request.cookies.get("authjs.session-token")?.value ??
    request.cookies.get("__Secure-authjs.session-token")?.value;

  if (!sessionToken) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("callbackUrl", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Note: Full auth verification (role checks, session validity)
  // is done server-side in API routes and page components via getApiSession()
  return NextResponse.next();
}

/**
 * ⚠**大きいPDFを受け取る4つの API と、撮った書類(画像30枚まで)を受け取る口は proxy を通さない**(2026-10-10・@codex PR#498 P1)。
 *   proxy があると Next.js は本文を proxyClientMaxBodySize(既定 10MB)まで先読みし、超えた分を
 *   黙って切る。上限を全体に上げると、クッキーの「有無」しか見ない proxy の手前で、認証前の
 *   送信に 51MB までメモリを使わせることになる。そこで対象の口だけを外す。
 *   ここは API なので proxy の役目(未ログインならログイン画面へ)は要らず、各 route が
 *   **本文を読む前に** getApiSession で本当の認証を行い、Content-Length で自分の上限を見る。
 *   ⚠外す口を増やすときも、その route が「認証 → 大きさの事前チェック → formData()」の
 *   順になっていることを確かめること(proxy-matcher-large-upload.test.ts)。
 */
// ⚠まとめてある PDF の分け方の案(split-analyze)と、分けて保存(split)も同じ大きさの PDF を受け取る(2026-10-28)。
// ⚠部屋の間取り図の PDF(20MB まで・2026-12-18)も同じ。
// ⚠iPhone のショートカットから 3D を受け取る口(api/shortcut/models・300MB まで・2026-12-25)も同じ。
//   ここはログインの cookie ではなく API トークンで入る。route が「トークン → Content-Length →
//   権限・物件・部屋 → 本文」の順で確かめ、本文は 8MB ずつ流して置く(一度にメモリへ載せない)。
export const LARGE_UPLOAD_API_PATTERN =
  "api/properties/[^/]+/attachments$|api/properties/[^/]+/attachments/scan$|api/properties/[^/]+/attachments/split$|api/properties/[^/]+/attachments/split-analyze$|api/import/paste$|api/import/paste/commit$|api/import/detect$|api/report-inbox$|api/properties/[^/]+/rooms/[^/]+/floorplan$|api/shortcut/models$";
/**
 * お客様の書類提出の受け口(ログインなし)。8MB を超える PDF を 30MB まで受け取って縮める(2026-11-06 発注者)。
 * proxy を通すと本文が 10MB で切られるので外す。route が本文を読む前に署名と Content-Length を確かめる
 * (proxy-matcher-large-upload.test.ts)。proxy の役目は無い(/submit/ はもともと公開)。
 */
export const SUBMIT_UPLOAD_PATTERN = "submit/[^/]+/upload$";

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|uploads/|api/properties/[^/]+/attachments$|api/properties/[^/]+/attachments/scan$|api/properties/[^/]+/attachments/split$|api/properties/[^/]+/attachments/split-analyze$|api/import/paste$|api/import/paste/commit$|api/import/detect$|api/report-inbox$|api/properties/[^/]+/rooms/[^/]+/floorplan$|api/shortcut/models$|submit/[^/]+/upload$).*)",
  ],
};
