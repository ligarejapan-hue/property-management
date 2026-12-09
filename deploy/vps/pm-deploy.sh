#!/usr/bin/env bash
# 本番反映スクリプト（docs/deploy.md §6 の手順を1本にしたもの）
#
# - VPS に root 所有で /usr/local/sbin/pm-deploy として置き、反映専用ユーザー deploy から sudo で呼ぶ。
#   （リポジトリ内のこのファイルを直接 sudo で実行しない。更新時は §6.1 の手順で置き直す）
# - GitHub Actions（.github/workflows/deploy.yml）から SSH 経由で呼ばれる。
# - Actions のログは外に出してよい形に保つ。標準出力には工程名と結果だけを出し、
#   各コマンドの出力は /var/log/pm-deploy/ （root のみ読める）に残す。
# - 版ごとの置き場（2026-12-09・手元の反映スクリプト deploy/vps/pm-deploy-local.sh と同じ作り）:
#     /opt/pm-releases/<日時>-<版>/ に新しい版を作り（動いているアプリの置き場には触れない）、
#     最後に矢印 /opt/property-management を付け替えて再起動する。
#     初回だけ、置き場を分ける前の /opt/property-management（本物のフォルダ）を /opt/pm-legacy-<日時> へ移す。
#
# 使い方:
#   pm-deploy [--migrate] [--expect-sha <40桁>]   反映する
#   pm-deploy --status                            今の版とサービス状態を表示する
# -E: 関数（step）の中で失敗したときも ERR トラップ（NG の表示）を動かす
set -Eeuo pipefail

APP_DIR=/opt/property-management
REL=/opt/pm-releases
KEEP=3
ENV_FILE=/etc/property-management/app.env
SERVICE=property-management
# 認証なしの死活確認（DB 疎通込み・成功 200 / 失敗 503）。/ はログイン画面へのリダイレクトで成功扱いになるため使わない。
HEALTH_URL=http://127.0.0.1:3000/api/health
LOG_DIR=/var/log/pm-deploy

usage() { echo "usage: pm-deploy [--migrate] [--expect-sha <40桁>] | --status" >&2; exit 2; }

MIGRATE=0
EXPECT_SHA=""
STATUS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --migrate) MIGRATE=1 ;;
    --status) STATUS=1 ;;
    --expect-sha)
      shift
      [[ "${1:-}" =~ ^[0-9a-f]{40}$ ]] || usage
      EXPECT_SHA="$1"
      ;;
    *) usage ;;
  esac
  shift
done

[ "$(id -u)" -eq 0 ] || { echo "root で実行してください（sudo 経由）" >&2; exit 2; }
CUR=$(readlink -f "$APP_DIR")   # 今動いている置き場（初回は /opt/property-management そのもの）

asw() { sudo -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm "$@"; }
aswe() { sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm "$@"; }

if [ "$STATUS" -eq 1 ]; then
  echo "version: $(asw git -C "$CUR" rev-parse HEAD)"
  echo "release: $CUR"
  echo "service: $(systemctl is-active "$SERVICE" || true)"
  exit 0
fi

exec 9>/run/pm-deploy.lock
flock -n 9 || { echo "別の反映が実行中です" >&2; exit 3; }

mkdir -p "$LOG_DIR"
chmod 700 "$LOG_DIR"
LOG="$LOG_DIR/$(date +%Y%m%d-%H%M%S).log"
: > "$LOG"
chmod 600 "$LOG"

NEWDIR=""
SWITCHED=0
CURRENT_STEP=""
# 失敗の知らせは、起動したときの標準エラー（fd 7）へ出す。step の中で失敗すると ERR トラップは
# その工程の出力先（ログのファイル）の中で動くため、>&2 だとログにだけ書かれて Actions の画面に出なかった（2026-12-09 の模型で発見）。
exec 7>&2
on_error() {
  echo "NG: 「${CURRENT_STEP}」で失敗しました。詳細は VPS の ${LOG} を確認してください。" >&7
  if [ "$SWITCHED" -eq 0 ]; then
    echo "    切り替えの前に止まりました。サービスは旧版のまま動いています。" >&7
  else
    echo "    切り替えのあとで止まりました。状態を見て §8 のロールバック（前の置き場へ戻す）を検討してください。" >&7
  fi
}
# 切り替える前に止まったら、作りかけの置き場を消す（今の置き場・releases の外は消さない）
cleanup() {
  if [ -n "$NEWDIR" ] && [ "$SWITCHED" -eq 0 ] && [ -d "$NEWDIR" ]; then
    case "$NEWDIR" in "$REL"/?*) ;; *) return 0 ;; esac
    [ "$NEWDIR" != "$(readlink -f "$APP_DIR")" ] || return 0
    rm -rf -- "$NEWDIR"
  fi
}
trap on_error ERR
trap cleanup EXIT

step() {
  CURRENT_STEP="$1"; shift
  echo "==> ${CURRENT_STEP}"
  echo "===== ${CURRENT_STEP} =====" >> "$LOG"
  "$@" >> "$LOG" 2>&1
}

BEFORE=$(asw git -C "$CUR" rev-parse HEAD)
echo "反映前の版: ${BEFORE}"

CURRENT_STEP="作業ツリーの確認"
if [ -n "$(asw git -C "$CUR" status --porcelain --untracked-files=no)" ]; then
  echo "NG: VPS の作業ツリーに未コミットの変更があります。手で確認してください。" >&2
  exit 4
fi

step "最新コードの取得" asw git -C "$CUR" fetch origin main
TARGET=$(asw git -C "$CUR" rev-parse origin/main)
if [ -n "$EXPECT_SHA" ]; then
  CURRENT_STEP="反映する版の確認"
  if ! asw git -C "$CUR" merge-base --is-ancestor "$EXPECT_SHA" origin/main; then
    echo "NG: 指定の版 ${EXPECT_SHA} が origin/main に含まれていません。" >&2
    exit 5
  fi
  TARGET="$EXPECT_SHA"
fi
CURRENT_STEP="反映する版の確認"
if ! asw git -C "$CUR" merge-base --is-ancestor "$BEFORE" "$TARGET"; then
  # 古い版を指定して再実行した場合など: 後ろへは戻さない（戻すのは §8 のロールバック）。依存の入れ直し・DB に触る前に止める。
  trap - ERR
  echo "NG: VPS の版（${BEFORE}）が指定の版（${TARGET}）より新しいか、別の系統です。" >&2
  echo "    最新の main で反映し直してください。何も変更していません。" >&2
  exit 8
fi

# 新しい置き場。名前は build の前に決める（build の結果は置き場の場所を覚えているので、あとから名前を変えない）
install -d -m 755 -o root -g root "$REL"
NEWDIR="$REL/$(date +%Y%m%d-%H%M%S)-${TARGET:0:8}"
install -d -m 755 -o www-data -g www-data "$NEWDIR"
echo "置き場: ${NEWDIR}"
step "新しい置き場へ取得" asw git clone -q --no-checkout "$CUR" "$NEWDIR"
step "取得元を GitHub に" asw git -C "$NEWDIR" remote set-url origin "$(asw git -C "$CUR" remote get-url origin)"
step "最新コードの取得（新しい置き場）" asw git -C "$NEWDIR" fetch origin main
step "コードの展開" asw git -C "$NEWDIR" checkout -q -B main "$TARGET"
step "追跡先の設定" asw git -C "$NEWDIR" branch -q --set-upstream-to=origin/main main
AFTER=$(asw git -C "$NEWDIR" rev-parse HEAD)
cd "$NEWDIR"

mkdir -p /var/www/.npm
chown www-data:www-data /var/www/.npm
step "依存のインストール" asw npm ci --include=dev --no-audit --no-fund

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

step "Prisma クライアントの生成" aswe npx prisma generate

if [ "$MIGRATE" -eq 1 ]; then
  # migration は足すだけの運用なので、切り替え前に流しても、動いている旧版はそのまま動く。
  step "マイグレーション" aswe npx prisma migrate deploy
else
  CURRENT_STEP="未適用マイグレーションの確認"
  echo "==> ${CURRENT_STEP}"
  echo "===== ${CURRENT_STEP} =====" >> "$LOG"
  if ! aswe npx prisma migrate status >> "$LOG" 2>&1; then
    trap - ERR
    echo "NG: 未適用の migration があるか、状態を確認できません。build と切り替えはしていません。" >&2
    echo "    migration を流す場合は migrate を有効にして反映し直してください。詳細: ${LOG}" >&2
    exit 6
  fi
fi

# VPS（メモリ 4GB）では Node.js の既定のヒープ上限（約 2GB）だと型チェックで落ちる
# （2026-10-23・Next.js 16.4.2 で「JavaScript heap out of memory」）。build のときだけ 3GB にする。
step "ビルド" aswe env NODE_OPTIONS=--max-old-space-size=3072 npm run build
step "本番依存へ戻す（devDependencies を削除）" asw npm prune --omit=dev
step "lock の揺れを戻す" asw git -C "$NEWDIR" restore package-lock.json

CURRENT_STEP="PDF 圧縮の自己診断"
echo "==> ${CURRENT_STEP}"
if ! sudo -u www-data python3 "$NEWDIR/scripts/pdf-compress.py" --self-test >> "$LOG" 2>&1; then
  echo "WARN: PDF 圧縮の自己診断に失敗しました（反映は続けます。§6 手順 7 を確認してください）"
fi

cd /
CURRENT_STEP="置き場の切り替え"
echo "==> ${CURRENT_STEP}"
PREV="$CUR"
if [ -L "$APP_DIR" ]; then
  # 別名で作った矢印を rename で重ねる＝途中で矢印が無い瞬間を作らない
  ln -sfn "$NEWDIR" "$APP_DIR.switching"
  mv -Tf "$APP_DIR.switching" "$APP_DIR"
else
  PREV="/opt/pm-legacy-$(date +%Y%m%d-%H%M%S)"
  mv -T "$APP_DIR" "$PREV"
  ln -s "$NEWDIR" "$APP_DIR"
  echo "    置き場を分ける前の版を ${PREV} へ移しました（戻すときに使えます）"
fi
SWITCHED=1

step "サービスの再起動" systemctl restart "$SERVICE"
sleep 5
CURRENT_STEP="サービスの起動確認"
systemctl is-active --quiet "$SERVICE"

CURRENT_STEP="応答の確認"
echo "==> ${CURRENT_STEP}"
CODE=000
for _ in $(seq 1 24); do
  CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$HEALTH_URL" || true)
  if [ "$CODE" = "200" ]; then break; fi
  sleep 5
done
if [ "$CODE" != "200" ]; then
  echo "NG: 再起動後の死活確認（/api/health）が 200 になりません（HTTP ${CODE}。503 は DB に届いていない）。詳細: ${LOG}" >&2
  echo "    前の置き場: ${PREV}（§8 のロールバック）" >&2
  exit 7
fi

# 新しいプロセスが新しい置き場で動き、systemd の ReadWritePaths が矢印の先の .next に効いているか
CURRENT_STEP="置き場の確認"
echo "==> ${CURRENT_STEP}"
PID=$(systemctl show -p MainPID --value "$SERVICE")
if [ "$(readlink -f "/proc/$PID/cwd")" != "$NEWDIR" ] \
  || ! nsenter -t "$PID" -m -- sh -c "touch '$NEWDIR/.next/.pm-rw-probe' && rm -f '$NEWDIR/.next/.pm-rw-probe'"; then
  trap - ERR
  echo "NG: サービスが新しい置き場で動いていないか、.next に書けません（unit の ReadWritePaths を確認）。前の置き場: ${PREV}" >&2
  exit 9
fi

# 古い置き場を消す（新しい KEEP 個と、今の置き場は残す）
CURRENT_STEP="古い置き場の片付け"
find "$REL" -mindepth 1 -maxdepth 1 -type d -printf '%p\n' | sort | head -n -"$KEEP" | while read -r d; do
  [ "$d" = "$NEWDIR" ] && continue
  rm -rf -- "$d"
done

trap - ERR
echo "OK: 反映しました"
echo "  反映前: ${BEFORE}"
echo "  反映後: ${AFTER}"
echo "  置き場: ${NEWDIR}"
echo "  migration: $([ "$MIGRATE" -eq 1 ] && echo '実行' || echo 'なし')"
echo "  応答: HTTP ${CODE}"
