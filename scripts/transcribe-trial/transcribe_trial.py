#!/usr/bin/env python3
"""商談の録音の文字起こし 試し運転(本体から呼ばない・試し専用)。

使い方は docs/local-transcribe-trial.md を参照。
  - モデルの取得:   transcribe_trial.py download --model kotoba|small|medium|all
  - 文字起こし:     transcribe_trial.py run --model kotoba --audio /opt/pm-transcribe/audio/x.m4a
  - 結果の一覧:     transcribe_trial.py summary

約束ごと:
  - 文字起こしの本文は結果のファイル(所有者だけ読める 0600)にだけ書く。画面・ログには出さない
    (商談の中身=個人情報を含むため)。画面に出すのは時間・メモリ・文字数などの数字だけ。
  - モデルは取得済みのものだけを使う(run は外へ通信しない。HF_HUB_OFFLINE=1 で起動される)。
  - 使うスレッド数は既定 2(--threads)。
"""

import argparse
import json
import os
import resource
import sys
import time
from datetime import datetime, timezone

# モデルの入手先と、取得する版(固定)。版を変えるときは docs の表も直す。
MODELS = {
    "kotoba": {
        "repo": "kotoba-tech/kotoba-whisper-v2.0-faster",
        "revision": "f44edd35eaeb2274e85ac7b31fb2c6f59ff1c4bc",
        # モデルの説明にある推奨の設定(長い音声で同じ文の繰り返しを防ぐ)
        "options": {"chunk_length": 15, "condition_on_previous_text": False},
    },
    "small": {
        "repo": "Systran/faster-whisper-small",
        "revision": "536b0662742c02347bc0e980a01041f333bce120",
        "options": {"condition_on_previous_text": False},
    },
    "medium": {
        "repo": "Systran/faster-whisper-medium",
        "revision": "08e178d48790749d25932bbc082711ddcfdfbc4f",
        "options": {"condition_on_previous_text": False},
    },
}


def log(msg):
    print(msg, file=sys.stderr, flush=True)


def peak_rss_mb():
    # Linux の ru_maxrss は KB 単位
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1)


def fmt_ts(sec):
    sec = max(0.0, sec)
    h = int(sec // 3600)
    m = int(sec % 3600 // 60)
    s = sec % 60
    return f"{h:02d}:{m:02d}:{s:05.2f}"


def cmd_download(args):
    from huggingface_hub import snapshot_download

    names = list(MODELS) if args.model == "all" else [args.model]
    for name in names:
        spec = MODELS[name]
        log(f"[取得] {name}: {spec['repo']} @ {spec['revision'][:10]}")
        t0 = time.monotonic()
        path = snapshot_download(repo_id=spec["repo"], revision=spec["revision"])
        log(f"[取得] {name}: 完了 {time.monotonic() - t0:.0f} 秒 → {path}")
    return 0


def cmd_run(args):
    if not os.path.isfile(args.audio):
        log(f"音声ファイルが見つかりません(読めません): {args.audio}")
        return 2
    os.makedirs(args.out_dir, exist_ok=True)

    from huggingface_hub import snapshot_download
    from faster_whisper import WhisperModel

    spec = MODELS[args.model]
    # 取得済みのものだけを使う(local_files_only)。無ければ download を先に。
    try:
        model_path = snapshot_download(
            repo_id=spec["repo"], revision=spec["revision"], local_files_only=True
        )
    except Exception:
        log(f"モデル {args.model} が未取得です。先に download --model {args.model} を実行してください。")
        return 3

    started_at = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
    t0 = time.monotonic()
    model = WhisperModel(
        model_path,
        device="cpu",
        compute_type=args.compute_type,
        cpu_threads=args.threads,
        num_workers=1,
    )
    load_sec = time.monotonic() - t0
    log(f"[{args.model}] モデル読み込み {load_sec:.1f} 秒・メモリ最大 {peak_rss_mb()} MB")

    options = dict(spec["options"])
    options.update(
        language="ja",
        beam_size=args.beam_size,
        vad_filter=not args.no_vad,
    )

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    base = os.path.join(args.out_dir, f"{stamp}-{args.model}")
    txt_path = base + ".txt"
    json_path = base + ".json"

    # 本文のファイルは所有者だけ読める(0600)で作る
    fd = os.open(txt_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    t1 = time.monotonic()
    segments, info = model.transcribe(args.audio, **options)
    duration = float(info.duration or 0.0)
    log(f"[{args.model}] 音声の長さ {fmt_ts(duration)}(無音を除くと {fmt_ts(float(info.duration_after_vad or duration))})")

    n_seg = 0
    n_chars = 0
    last_report = time.monotonic()
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        for seg in segments:
            text = seg.text.strip()
            f.write(f"[{fmt_ts(seg.start)} → {fmt_ts(seg.end)}] {text}\n")
            n_seg += 1
            n_chars += len(text)
            now = time.monotonic()
            if now - last_report >= 30:
                pct = (seg.end / duration * 100) if duration else 0
                log(f"[{args.model}] 進み {fmt_ts(seg.end)} / {fmt_ts(duration)}({pct:.0f}%)・経過 {now - t1:.0f} 秒・メモリ最大 {peak_rss_mb()} MB")
                last_report = now
    transcribe_sec = time.monotonic() - t1

    summary = {
        "model": args.model,
        "repo": spec["repo"],
        "revision": spec["revision"],
        "compute_type": args.compute_type,
        "threads": args.threads,
        "beam_size": args.beam_size,
        "vad_filter": not args.no_vad,
        "started_at": started_at,
        "audio_file": os.path.basename(args.audio),
        "audio_seconds": round(duration, 1),
        "model_load_seconds": round(load_sec, 1),
        "transcribe_seconds": round(transcribe_sec, 1),
        # 処理時間 ÷ 音声の長さ。1.0 なら 1 時間の録音に 1 時間かかる
        "real_time_factor": round(transcribe_sec / duration, 3) if duration else None,
        "estimated_seconds_per_hour_of_audio": round(transcribe_sec / duration * 3600) if duration else None,
        "peak_rss_mb": peak_rss_mb(),
        "segments": n_seg,
        "characters": n_chars,
        "transcript_file": os.path.basename(txt_path),
    }
    fd2 = os.open(json_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd2, "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)

    # 画面には数字だけ(本文は出さない)
    print("==== 結果 ====")
    print(f"モデル            : {args.model}({spec['repo']}・{args.compute_type}・スレッド {args.threads})")
    print(f"音声の長さ        : {fmt_ts(duration)}")
    print(f"モデル読み込み    : {load_sec:.1f} 秒")
    print(f"文字起こし        : {transcribe_sec:.1f} 秒(音声の長さの {summary['real_time_factor']} 倍)")
    if summary["estimated_seconds_per_hour_of_audio"] is not None:
        est = summary["estimated_seconds_per_hour_of_audio"]
        print(f"1時間の録音なら   : 約 {est // 3600} 時間 {est % 3600 // 60} 分(この速さのまま比例させた見込み)")
    print(f"メモリの最大      : {summary['peak_rss_mb']} MB(この処理だけ)")
    print(f"区切り・文字数    : {n_seg} 区切り・{n_chars} 文字")
    print(f"本文              : {txt_path}")
    print(f"数字のまとめ      : {json_path}")
    return 0


def cmd_summary(args):
    import glob

    files = sorted(glob.glob(os.path.join(args.out_dir, "*.json")))
    if not files:
        print("結果がまだありません")
        return 0
    print("日時                       モデル  音声(分)  処理(分)  倍率   1時間なら(分)  メモリ最大(MB)  文字数")
    for path in files:
        with open(path, encoding="utf-8") as f:
            s = json.load(f)
        per_hour = s.get("estimated_seconds_per_hour_of_audio")
        print(
            f"{s.get('started_at', ''):<26} {s.get('model', ''):<7} "
            f"{s.get('audio_seconds', 0) / 60:>8.1f}  {s.get('transcribe_seconds', 0) / 60:>8.1f}  "
            f"{s.get('real_time_factor') or 0:>5.2f}  {(per_hour or 0) / 60:>13.0f}  "
            f"{s.get('peak_rss_mb', 0):>14.0f}  {s.get('characters', 0):>6}"
        )
    return 0


def main():
    p = argparse.ArgumentParser(description="文字起こし 試し運転(faster-whisper)")
    sub = p.add_subparsers(dest="cmd", required=True)

    d = sub.add_parser("download", help="モデルを取得する(通信あり)")
    d.add_argument("--model", required=True, choices=list(MODELS) + ["all"])

    r = sub.add_parser("run", help="文字起こしする(通信なし)")
    r.add_argument("--model", required=True, choices=list(MODELS))
    r.add_argument("--audio", required=True, help="音声ファイル(m4a/mp3/wav など)")
    r.add_argument("--out-dir", default="/opt/pm-transcribe/results")
    r.add_argument("--threads", type=int, default=2)
    r.add_argument("--compute-type", default="int8", help="既定 int8(CPU で軽い)")
    r.add_argument("--beam-size", type=int, default=5, help="小さいほど速いが粗くなる(1〜5)")
    r.add_argument("--no-vad", action="store_true", help="無音の飛ばしを切る(既定は飛ばす)")

    sm = sub.add_parser("summary", help="これまでの結果を表で並べる(本文は出さない)")
    sm.add_argument("--out-dir", default="/opt/pm-transcribe/results")

    args = p.parse_args()
    if args.cmd == "download":
        return cmd_download(args)
    if args.cmd == "summary":
        return cmd_summary(args)
    return cmd_run(args)


if __name__ == "__main__":
    sys.exit(main())
