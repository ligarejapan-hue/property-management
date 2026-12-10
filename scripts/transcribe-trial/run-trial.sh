#!/usr/bin/env bash
# 文字起こし 試し運転を「本体を巻き込まない枠」の中で 1 回動かす(root で実行)。
#   使い方: bash /opt/pm-transcribe/bin/run-trial.sh <kotoba|small|medium> <音声ファイル>
#   例:     bash /opt/pm-transcribe/bin/run-trial.sh kotoba /opt/pm-transcribe/audio/test-10min.m4a
#
# 枠(環境変数で変えられる):
#   MEMORY_MAX   この処理が使えるメモリの上限。超えたらこの処理だけが止まる(既定 1800M)
#   CPU_QUOTA    CPU の上限。200% = 4 コアのうち 2 コア分(既定 200%)
#   THREADS      文字起こしのスレッド数(既定 2)
#   BEAM_SIZE    1〜5。小さいほど速い(既定 5)
# 優先度: nice 19(いちばん低い)・ディスクの読み書きも「空いているときだけ」(idle)。
# 外へは通信しない(PrivateNetwork=yes)。専用ユーザー pm-transcribe で動かし、本体のファイルは読めない。
set -euo pipefail

BASE=/opt/pm-transcribe
MODEL="${1:-}"
AUDIO="${2:-}"
MEMORY_MAX="${MEMORY_MAX:-1800M}"
CPU_QUOTA="${CPU_QUOTA:-200%}"
THREADS="${THREADS:-2}"
BEAM_SIZE="${BEAM_SIZE:-5}"

if [ "$(id -u)" -ne 0 ]; then
  echo "root で実行してください(systemd-run で枠を作るため)" >&2
  exit 1
fi
case "$MODEL" in
  kotoba|small|medium) ;;
  *) echo "使い方: $0 <kotoba|small|medium> <音声ファイル>" >&2; exit 1 ;;
esac
if [ -z "$AUDIO" ] || [ ! -f "$AUDIO" ]; then
  echo "音声ファイルがありません: ${AUDIO:-(未指定)}" >&2
  exit 1
fi
case "$(readlink -f "$AUDIO")" in
  "$BASE"/audio/*) ;;
  *) echo "音声ファイルは $BASE/audio/ の下に置いてください(専用ユーザーが読める場所)" >&2; exit 1 ;;
esac

UNIT="pm-transcribe-trial-$(date +%Y%m%d%H%M%S)"
echo "開始: $(date '+%F %T')・モデル=$MODEL・メモリ上限=$MEMORY_MAX・CPU上限=$CPU_QUOTA・スレッド=$THREADS"
echo "(止めたいとき: 別の画面で systemctl stop $UNIT)"

# --wait で終わるまで待ち、終わると systemd が「かかった時間・CPU 時間・メモリの最大(Memory peak)」を出す
RC=0
systemd-run \
  --unit="$UNIT" --wait --pipe --collect \
  -p User=pm-transcribe -p Group=pm-transcribe \
  -p MemoryMax="$MEMORY_MAX" -p MemorySwapMax=0 \
  -p CPUQuota="$CPU_QUOTA" \
  -p Nice=19 -p IOSchedulingClass=idle \
  -p NoNewPrivileges=yes -p PrivateTmp=yes -p PrivateNetwork=yes \
  -p ProtectSystem=strict -p ProtectHome=yes \
  -p ReadWritePaths="$BASE/results" \
  -p WorkingDirectory="$BASE" \
  -p Environment=HF_HOME="$BASE/hf" \
  -p Environment=HF_HUB_OFFLINE=1 \
  -p Environment=OMP_NUM_THREADS="$THREADS" \
  "$BASE/venv/bin/python" -I "$BASE/bin/transcribe_trial.py" run \
    --model "$MODEL" --audio "$AUDIO" --out-dir "$BASE/results" \
    --threads "$THREADS" --beam-size "$BEAM_SIZE" || RC=$?
echo "終了: $(date '+%F %T')・終了コード=$RC(0 以外は失敗。メモリ上限で止まると result 'oom-kill' と出る)"
exit $RC
