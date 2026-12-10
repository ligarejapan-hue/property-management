#!/usr/bin/env bash
# 本体の応答の速さを一定間隔で測り、最後に「中央値・遅い方から5%・最大・失敗数」をまとめる。
#   使い方: bash /opt/pm-transcribe/bin/measure-latency.sh <ラベル> [秒数]
#   例:     bash /opt/pm-transcribe/bin/measure-latency.sh before 300   (文字起こし前に5分)
#           bash /opt/pm-transcribe/bin/measure-latency.sh during 600   (文字起こし中に10分)
# 測る先(サーバーの中から直接・外へは出ない):
#   /api/health … DB まで届くかを見る口(ログイン不要・中身に個人情報なし)
#   /login      … 画面を1枚作る口(ログイン不要)
# 間隔は INTERVAL(既定 5 秒)。結果は /opt/pm-transcribe/results/latency-<ラベル>-<日時>.tsv
set -euo pipefail

LABEL="${1:-}"
DURATION="${2:-300}"
INTERVAL="${INTERVAL:-5}"
BASE_URL="${BASE_URL:-http://127.0.0.1:3000}"
OUT_DIR=/opt/pm-transcribe/results

case "$LABEL" in
  ''|*[!a-zA-Z0-9_-]*) echo "使い方: $0 <ラベル(英数字)> [秒数]" >&2; exit 1 ;;
esac
mkdir -p "$OUT_DIR"
OUT="$OUT_DIR/latency-$LABEL-$(date +%Y%m%d-%H%M%S).tsv"
printf 'time\tpath\thttp_code\tseconds\tcurl_exit\n' > "$OUT"

echo "測定: $LABEL・${DURATION} 秒・${INTERVAL} 秒ごと → $OUT"
END=$(( $(date +%s) + DURATION ))
while [ "$(date +%s)" -lt "$END" ]; do
  for path in /api/health /login; do
    # 10 秒で打ち切り。curl が失敗で終わったら(打ち切り・本文の途中切れなど)、
    # 番号が 200 でも失敗に数える(curl_exit が 0 以外)
    rc=0
    r=$(curl -s -o /dev/null --max-time 10 -w '%{http_code}\t%{time_total}' "$BASE_URL$path") || rc=$?
    [ -n "$r" ] || r=$'000\t10'
    printf '%s\t%s\t%s\t%s\n' "$(date +%T)" "$path" "$r" "$rc" >> "$OUT"
  done
  sleep "$INTERVAL"
done

echo "==== まとめ($LABEL)・単位は秒 ===="
for path in /api/health /login; do
  awk -F'\t' -v p="$path" 'NR>1 && $2==p {print $4, $3, $5}' "$OUT" | sort -n | awk -v p="$path" '
    { t[NR]=$1; if ($2 != "200" || $3 != "0") bad++ }
    END {
      if (NR == 0) { print p ": 記録なし"; exit }
      i50 = int((NR + 1) * 0.50); if (i50 < 1) i50 = 1
      i95 = int(NR * 0.95 + 0.999); if (i95 > NR) i95 = NR
      printf "%-12s 回数=%d 中央値=%.3f 遅い方5%%=%.3f 最大=%.3f 失敗=%d\n", p, NR, t[i50], t[i95], t[NR], bad+0
    }'
done
