#!/bin/bash
# property-management 本番反映(手元からの経路)。docs/deploy.md §6.1a。
#
# ★版ごとの置き場(2026-12-09):
#   /opt/pm-releases/<日時>-<版>/   … 版ごとの置き場(git・node_modules・.next を全部持つ)
#   /opt/property-management        … 今使う置き場を指す矢印(シンボリックリンク)。systemd はここから起動する
#   新しい版は別の置き場で 取得 → 依存の入れ直し → prisma →(migration があればバックアップ → migrate)→ build → prune まで済ませ、
#   最後に矢印を付け替えて再起動する。動いているアプリの置き場には一切触れない
#   (2026-12-09、同じ置き場で npm ci している間に、取引の書類の画面が部品を読めず 2 分ほど 500 になった)。
#   初回だけ、置き場を分ける前の /opt/property-management(本物のフォルダ)を /opt/pm-legacy-<日時> へ移して矢印に替える。
#
# - ユーザーが「反映して」と指示したときだけ、その指示を受けた 1 つのセッションが使う(CLAUDE.md §13)。
# - VPS 上で root が実行する。手元(Git Bash)から:
#     scp deploy/vps/pm-deploy-local.sh root@133.117.72.225:/root/pm-deploy.sh
#     ssh root@133.117.72.225 'chmod 700 /root/pm-deploy.sh; nohup /root/pm-deploy.sh <想定SHA先頭8桁> > /root/pm-deploy.log 2>&1 & echo started'
#   終わったかは /root/pm-deploy.log の最後の行で見る
#   (DEPLOY_DONE / BUILD_OK_NO_RESTART / SWITCH_DONE / ROLLBACK_DONE / SMOKE_NG / FAILED_AT / LOCKED / UNEXPECTED_SHA / WORKTREE_DIRTY)。
# - 鍵は GitHub Actions 側(/usr/local/sbin/pm-deploy)と同じ /run/pm-deploy.lock。どちらの経路でも同時に 1 本だけ動く。
#   こちらは鍵が取れなければ最大 LOCK_WAIT 秒(既定 1800)待ち、待ちきれなければ何も変えずに LOCKED で終わる。
#   Actions 側は鍵が取れなければすぐに止まる(「別の反映が実行中です」)。
#
# 使い方:
#   pm-deploy.sh <想定SHA先頭8桁> [norestart]   反映する(norestart = 作るだけで切り替えない)
#   pm-deploy.sh switch <置き場の名前>          その置き場へ切り替えて再起動する(norestart で作った版を出すとき)
#   pm-deploy.sh rollback                      ひとつ前の置き場へ戻して再起動する(DB は戻さない)
# 環境: LOCK_WAIT = 鍵を待つ秒数(既定 1800)
# -E: 関数(switch_to など)の中で失敗したときも ERR トラップ(FAILED_AT の表示)を動かす
set -Eeuo pipefail
CMD="${1:?想定SHA(先頭8桁)か switch / rollback を渡してください}"
ARG2="${2:-}"
LOCK_WAIT="${LOCK_WAIT:-1800}"
APP=/opt/property-management
REL=/opt/pm-releases
KEEP=3                       # 残す置き場の数(今の置き場は数に関係なく消さない)
NEWDIR=""; SWITCHED=0; KEEP_NEWDIR=0; NG=0
on_err() {
  if [ "$SWITCHED" = 1 ]; then echo "FAILED_AT line $1 (切り替えのあとで止まった・状態を見て /root/pm-deploy.sh rollback を検討)"
  else echo "FAILED_AT line $1 (切り替えの前=本番は旧版のまま動いている)"; fi
}
# 切り替える前に止まったら、作りかけの置き場を消す(今の置き場・releases の外は消さない)
cleanup() {
  if [ -n "$NEWDIR" ] && [ "$SWITCHED" = 0 ] && [ "$KEEP_NEWDIR" = 0 ] && [ -d "$NEWDIR" ]; then
    case "$NEWDIR" in "$REL"/?*) ;; *) return 0;; esac
    [ "$NEWDIR" != "$(readlink -f "$APP")" ] || return 0
    rm -rf -- "$NEWDIR" && echo "REMOVED_UNUSED_RELEASE $NEWDIR"
  fi
}
trap 'on_err $LINENO' ERR
trap cleanup EXIT

# ★排他の鍵(Actions 側と共通)。別の反映と同時に依存を入れ直すと node_modules が壊れる(2026-10-11)。
#   鍵を取るまでは本番を何も変えない。鍵ファイルは消さない(/run は再起動で消えるが、次に作り直される)。
LOCK=/run/pm-deploy.lock
WAITED=0
exec 9>"$LOCK"
flock -n 9 || {
  echo "WAITING_LOCK(別の反映が実行中・最大 ${LOCK_WAIT} 秒待つ。相手は fuser -v $LOCK で見る)"
  WAITED=1
  flock -w "$LOCK_WAIT" 9 || { echo "LOCKED(${LOCK_WAIT} 秒待っても鍵が空かない・何も変えていない)"; exit 1; }
  echo "LOCK_ACQUIRED"
}
# 移行の間の守り: 鍵を /root/pm-deploy.lock に置いていた古い写しが動いていても重ならないよう、古い鍵も取る
# (取る順はいつも新しい鍵 → 古い鍵。Actions 側は新しい鍵だけ・古い写しは古い鍵だけなので、待ち合いで止まらない)。
exec 8>/root/pm-deploy.lock
flock -w "$LOCK_WAIT" 8 || { echo "LOCKED(古い鍵 /root/pm-deploy.lock が空かない・何も変えていない)"; exit 1; }
# ---- 鍵ここまで

GIT="sudo -n -u www-data env HOME=/var/www git"   # git は必ず www-data(root だと .git/index が root 所有になり次から壊れる)
W="sudo -n -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1"
PRE_DIR=/var/backups/property-management/pre-migration
[ -e "$APP" ] || { echo "FAILED_AT start($APP が無い)"; exit 1; }
CUR=$(readlink -f "$APP")      # 今動いている置き場(初回は /opt/property-management そのもの)
install -d -m 755 -o root -g root "$REL"

# 切り替えて再起動し、確かめる。$1 = 切り替え先の置き場(絶対パス)。結果は NG(0=よし)・PID_NEW に入る
switch_to() {
  local target="$1" prev code cwd
  prev=$(readlink -f "$APP")
  if [ -L "$APP" ]; then
    # 矢印の付け替えは、別名で作った矢印を rename で重ねる=途中で矢印が無い瞬間を作らない
    ln -sfn "$target" "$APP.switching"
    mv -Tf "$APP.switching" "$APP"
  else
    # 初回: 置き場を分ける前の本物のフォルダを退避名へ移し、矢印に替える(動いているプロセスはそのまま動き続ける)
    prev="/opt/pm-legacy-$(date +%Y%m%d-%H%M%S)"
    mv -T "$APP" "$prev"
    ln -s "$target" "$APP"
    echo "LEGACY_MOVED $prev(置き場を分ける前の版。rollback で戻れる・不要になったら消してよい)"
  fi
  SWITCHED=1
  echo "SWITCHED $prev -> $target"

  PID_OLD=$(systemctl show -p MainPID --value property-management)
  systemctl restart property-management    # 鍵(fd 9)を持ったまま=もう一方の経路の restart と重ならない
  for i in $(seq 1 30); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://localhost:3000/login || true)
    [ "$code" = 200 ] && break; sleep 2
  done
  PID_NEW=$(systemctl show -p MainPID --value property-management)
  echo "PID $PID_OLD -> $PID_NEW $(systemctl is-active property-management)"
  journalctl -u property-management --since "3 min ago" --no-pager | grep -E "Ready in" | tail -1 || true
  echo "--- err(3分):"; journalctl -u property-management -p err --since "3 min ago" --no-pager | tail -5 || true

  # smoke: 期待コードと違えば SMOKE_NG。/uploads/probe=401 が最重要(200 なら認可の回帰=即異常)。
  # /api/health は DB まで届くかを見る(届かなければ 503)。Actions 側と同じ確認(@codex #647 P2)。
  NG=0
  for pair in "/api/health:200" "/:307" "/login:200" "/uploads/probe:401" "/t/probe:302" "/help:307" "/properties:307" "/admin/sale-dm-settings:307"; do
    p=${pair%%:*}; want=${pair##*:}
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://localhost:3000$p" || true)
    echo "$p -> $code (期待 $want)"; [ "$code" = "$want" ] || NG=1
  done
  # 新しいプロセスが切り替え先で動いているか。systemd の ReadWritePaths(/opt/property-management/.next)が
  # 矢印の先の .next に効いているか(書けないと画像の縮小の控えなどが保存できない)を、プロセスの中から書いて確かめる。
  cwd=$(readlink -f "/proc/$PID_NEW/cwd" || true)
  if [ "$cwd" = "$target" ]; then echo "CWD_OK $cwd"; else echo "CWD_NG $cwd(期待 $target)"; NG=1; fi
  if nsenter -t "$PID_NEW" -m -- sh -c "touch '$target/.next/.pm-rw-probe' && rm -f '$target/.next/.pm-rw-probe'"; then
    echo "NEXT_WRITABLE_OK"
  else
    echo "NEXT_WRITABLE_NG(サービスから $target/.next に書けない・unit の ReadWritePaths を確かめる)"; NG=1
  fi
}

# 置き場を古い順に並べる(名前が <日時>-<版> なので、名前の順=作った順)
list_releases() { find "$REL" -mindepth 1 -maxdepth 1 -type d -printf '%p\n' | sort; }

# 古い置き場を消す(新しい KEEP 個と、今の置き場は残す)。smoke まで通ったときだけ呼ぶ。
prune_releases() {
  local cur d; cur=$(readlink -f "$APP")
  list_releases | head -n -"$KEEP" | while read -r d; do
    [ "$d" = "$cur" ] && continue
    rm -rf -- "$d" && echo "PRUNED $d"
  done
  # migration 前の DB の控えも、smoke まで通ったあとで3世代に
  ls -1t "$PRE_DIR"/db-*.dump 2>/dev/null | tail -n +4 | xargs -r rm -- || true
}

case "$CMD" in
  switch)
    [ -n "$ARG2" ] || { echo "FAILED_AT switch(置き場の名前を渡してください)"; exit 1; }
    T="$REL/${ARG2##*/}"
    [ -d "$T/.next" ] || { echo "FAILED_AT switch($T に build 済みの版が無い)"; exit 1; }
    [ "$T" != "$CUR" ] || { echo "SWITCH_DONE(もう $T を使っている・何も変えていない)"; exit 0; }
    switch_to "$T"
    if [ "$NG" = 0 ]; then prune_releases; echo "SWITCH_DONE $CUR -> $T pid=$PID_NEW"; else echo "SMOKE_NG switch $CUR -> $T(戻す: /root/pm-deploy.sh rollback)"; fi
    exit 0
    ;;
  rollback)
    # ひとつ前 = 今の置き場より名前が前のうち最後のもの。無ければ置き場を分ける前の版(/opt/pm-legacy-*)
    T=$(list_releases | awk -v c="$CUR" '$0 < c' | tail -1)
    [ -n "$T" ] || T=$(find /opt -mindepth 1 -maxdepth 1 -type d -name 'pm-legacy-*' -printf '%p\n' | sort | tail -1)
    if [ -z "$T" ] || [ "$T" = "$CUR" ] || [ ! -d "$T/.next" ]; then echo "FAILED_AT rollback(戻せる置き場が無い)"; exit 1; fi
    echo "ROLLBACK $CUR -> $T(DB は戻さない=migration は足すだけの運用)"
    switch_to "$T"
    # 戻したあとは、古い置き場を消さない(戻した先も、戻す前も残す)
    if [ "$NG" = 0 ]; then echo "ROLLBACK_DONE $CUR -> $T pid=$PID_NEW"; else echo "SMOKE_NG rollback $CUR -> $T"; fi
    exit 0
    ;;
esac

EXPECT="$CMD"
MODE="$ARG2"
GC="$GIT -C $CUR"
OLD=$($GC rev-parse --short=8 HEAD)
$GC fetch -q origin                      # GitHub が遅いと失敗することがある=そのまま再実行してよい(まだ何も変えていない)
NEW=$($GC rev-parse --short=8 origin/main)
case "$NEW" in "$EXPECT"*) ;; *) echo "UNEXPECTED_SHA origin/main=$NEW 想定=$EXPECT"; exit 1;; esac
# 待っている間にもう一方の経路が同じ版まで進めていても、作り直す(相手が build や再起動の途中で失敗していても直るように)
if [ "$WAITED" = 1 ] && [ "$OLD" = "$NEW" ]; then
  echo "SAME_VERSION_AFTER_WAIT $NEW(待っている間に別の反映がこの版まで進めた・念のため作り直す)"
fi
$GC merge-base --is-ancestor HEAD origin/main   # 後ろへは戻さない(戻すのは rollback)

# 新しい置き場。名前は build の前に決める(build の結果は置き場の場所を覚えているので、あとから名前を変えない)
NEWDIR="$REL/$(date +%Y%m%d-%H%M%S)-$NEW"
install -d -m 755 -o www-data -g www-data "$NEWDIR"
echo "RELEASE=$NEWDIR"
G="$GIT -C $NEWDIR"
$GIT clone -q --no-checkout "$CUR" "$NEWDIR"    # 同じディスクなので中身はハードリンク=速い・小さい
$G remote set-url origin "$($GC remote get-url origin)"
$G fetch -q origin
[ "$($G rev-parse --short=8 origin/main)" = "$NEW" ] || { echo "UNEXPECTED_SHA(取得の途中で main が進んだ・やり直す)"; exit 1; }
$G checkout -q -B main origin/main               # 対象は必ず origin/main(full SHA の手打ちは捏造事故の実績あり)
$G branch -q --set-upstream-to=origin/main main
cd "$NEWDIR"

$W npm ci --include=dev                  # devDeps 込み(build が vitest.config.ts を型チェックする)
set -a; . /etc/property-management/app.env; set +a
# heap 3072 が無いと build が heap 不足で落ちる(2026-10-15)。npx ではなく .bin を直に呼ぶ(npx は別の版を取りに行く)。
WE="sudo -E -n -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 NODE_OPTIONS=--max-old-space-size=3072"
$WE ./node_modules/.bin/prisma generate
# ★migration がある回は直前に DB のバックアップ(足すだけでも取る・ユーザー指示 2026-11-01・docs/deploy.md §6 の手順 3.5)。
#   取れない・読めないときは ERR で止まり、migrate へ進まない(切り替え前=本番は旧版のまま)。
#   取るかどうかは「この回の git の差分に migration がある」か「DB に未適用の migration がある(migrate status が 0 以外)」で決める。
#   途中で落ちたあとの再実行・別の経路が版だけ進めた後でも、git の差分は空だが migration は未適用のまま(@codex #647 P1)。
#   migrate status は状態を確かめられないときも 0 以外を返す=そのときも控えを取る(安全側)。
#   migration は足すだけの運用なので、切り替え前に流しても、動いている旧版はそのまま動く。
if [ -n "$($G diff --name-only "$OLD" HEAD -- prisma/migrations)" ] || ! $WE ./node_modules/.bin/prisma migrate status > /dev/null 2>&1; then
  install -d -m 700 -o root -g root "$PRE_DIR"
  PRE_DUMP="$PRE_DIR/db-$OLD-$(date +%Y%m%d-%H%M%S).dump"
  ( umask 077; pg_dump "${DATABASE_URL%%\?*}" -Fc --no-owner --no-privileges -f "$PRE_DUMP" )
  pg_restore --list "$PRE_DUMP" > /dev/null
  echo "PRE_MIGRATION_BACKUP=$PRE_DUMP $(du -h "$PRE_DUMP" | cut -f1)"
fi
$WE ./node_modules/.bin/prisma migrate deploy   # migrate status を前のゲートにしない(pending だと exit 1)
$WE npm run build
$W npm prune --omit=dev
$G restore package-lock.json
DIRTY=$($G status --porcelain | grep -v '^??' || true)   # grep の空一致(exit 1)で set -e が止まらないよう || true
[ -z "$DIRTY" ] || { echo "WORKTREE_DIRTY:"; echo "$DIRTY"; exit 1; }
echo "BUILD_OK $OLD -> $NEW"

if [ "$MODE" = "norestart" ]; then
  KEEP_NEWDIR=1
  echo "BUILD_OK_NO_RESTART release=${NEWDIR##*/}(出すときは /root/pm-deploy.sh switch ${NEWDIR##*/})"
  exit 0
fi

cd /
switch_to "$NEWDIR"
$G status --porcelain | grep -v '^??' || echo "git clean"
if [ "$NG" = 0 ]; then
  prune_releases
  echo "DEPLOY_DONE $OLD -> $NEW pid=$PID_NEW release=${NEWDIR##*/}"
else
  echo "SMOKE_NG $OLD -> $NEW(戻す: /root/pm-deploy.sh rollback)"
fi
