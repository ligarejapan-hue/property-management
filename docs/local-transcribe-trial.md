# 商談の録音の文字起こし 試し運転(自社サーバー・無料のモデル)

> 目的: 有料の AI を使わず、本番の VPS(4コア・メモリ 3.8GB・GPU なし)で文字起こしが
> **実用の速さで・本体を遅くせずに**できるかを確かめる。機能(録音の画面・要点の整理・コメントへの反映)は
> この結果を見てから決める。
>
> - 置き場は本体と切り離した `/opt/pm-transcribe` だけ。本体(`/opt/property-management`・package.json・DB)には触らない
> - 本体のコードからは呼ばない。試しが終わったら置き場ごと消せる(→ [6. 消し方](#6-消し方))
> - スクリプト: `scripts/transcribe-trial/`(`transcribe_trial.py`・`run-trial.sh`・`measure-latency.sh`・`requirements.txt`)
> - 下の手順はすべて **VPS のコンソールで root として 1 行ずつ**貼る(Claude Code は VPS に入らない)

## 1. 比べるモデル

| 呼び名 | 入手先(Hugging Face) | ダウンロードの大きさ | ライセンス | 特徴 |
|---|---|---|---|---|
| `kotoba` | `kotoba-tech/kotoba-whisper-v2.0-faster`(版 `f44edd35`) | 約 1.52GB | 変換版の説明=MIT / 元の `kotoba-tech/kotoba-whisper-v2.0`=Apache-2.0 | 日本語向けに学習し直した軽い版(デコーダーが 2 層)。日本語の精度が良いと言われる本命 |
| `small` | `Systran/faster-whisper-small`(版 `536b0662`) | 約 0.49GB | MIT(元の OpenAI Whisper も MIT) | いちばん軽い。速さの下限を見る |
| `medium` | `Systran/faster-whisper-medium`(版 `08e178d4`) | 約 1.53GB | MIT(同上) | 汎用の中くらい。kotoba と精度・速さを比べる |

- 合計 約 3.5GB。ファイルは FP16 で配られ、読み込むときに int8(CPU 向けの軽い形)に変えて使う。重みのメモリはファイルの約半分になるが、**実際のメモリの最大は実測で見る**
- 版は `transcribe_trial.py` の `MODELS` で固定している(勝手に新しい版にならない)
- ライセンス: どれも**社内での利用・商用利用は可**。kotoba は元が Apache-2.0 なので、配布するならそちらの条件(ライセンス文を添える)に合わせる。社内のサーバーで動かすだけなら配布にあたらない
- ⚠ 未確認: kotoba の学習データ(ReazonSpeech など)の利用条件がモデルの利用に及ぶかは、モデルの説明には書かれていない。本採用の前に `https://huggingface.co/kotoba-tech/kotoba-whisper-v2.0` の説明と学習データの条件を読む
- 使う部品(`/opt/pm-transcribe/venv` にだけ入る): faster-whisper 1.2.1(MIT)・CTranslate2 4.9.2(MIT)・PyAV 16.1.0(BSD・同梱の FFmpeg は LGPL。19 系は faster-whisper 1.2.1 と合わないので固定)・onnxruntime(MIT・無音の判定に使う。無音判定のモデル Silero VAD は faster-whisper に同梱=MIT)
- 参考(今回のスクリプトでは試さない): **whisper.cpp**(MIT)用の `kotoba-tech/kotoba-whisper-v2.0-ggml`(Apache-2.0・約 1.52GB／軽い q5_0 は約 0.54GB)。モデルの説明にある Mac での比べ方では、長い音声で whisper.cpp のほうが faster-whisper より速かった(50 分の音声で 581 秒 対 2601 秒)。ただしサーバーでの組み立て(cmake・コンパイラ)が要るので、**faster-whisper が遅すぎたときの次の候補**にする

## 2. 入れ方(1 行ずつ)

時間帯: ダウンロード(約 3.5GB)と部品の取り込みがあるので、**使う人の少ない時間**に。

⚠ **始める前に SSH をつなぎ直す**(2026-12-09 より前から開いたままの画面は使わない)。古い画面は、表示が
`/opt/property-management` のままでも、実際には古い版のフォルダ(`/opt/pm-legacy-…`)の中に居ることがある
(`pwd -P` でも見分けられない)。この手順はどのコマンドも場所を省略せずに書いてあるが、念のため最初に `cd /opt` する。

### 2-0. 前提を見る

```bash
cd /opt
uname -m                              # x86_64 であること
python3 --version                     # 3.12.x(Ubuntu 24.04)
free -m                               # available が 2000 以上あること
df -h /opt                            # 空きが 6GB 以上あること
systemctl --version | head -1         # systemd 255 前後
dpkg -l python3.12-venv 2>/dev/null | grep ^ii || echo "venv 部品なし(次で入れる)"
```

### 2-1. 置き場と専用ユーザーを作る

```bash
apt-get install -y python3-venv       # 2-0 で「venv 部品なし」と出たときだけ。入れたことを覚えておく(6. で外す)
useradd --system --no-create-home --shell /usr/sbin/nologin pm-transcribe
mkdir -p /opt/pm-transcribe/bin /opt/pm-transcribe/audio /opt/pm-transcribe/results /opt/pm-transcribe/hf
chown pm-transcribe:pm-transcribe /opt/pm-transcribe/results /opt/pm-transcribe/hf
chmod 700 /opt/pm-transcribe/results
chown root:pm-transcribe /opt/pm-transcribe/audio && chmod 750 /opt/pm-transcribe/audio
```

### 2-2. スクリプトを取り出す(VPS にあるリポジトリから・本体の反映は不要)

リポジトリは非公開なので、GitHub の画面の URL からは取れない(404)。本番の反映と同じく、VPS にあるリポジトリで
**www-data の読み取り専用の鍵**を使って取得し、そこからファイルだけを取り出す。

- 本番のリポジトリの場所: 2026-12-09 から `/opt/property-management` は**今動いている版の置き場**
  (`/opt/pm-releases/<日時>-<版>/`)を指すリンク。取得・取り出しは、そのリンクの先で行う
- 取得したものはリポジトリの記録(`.git` の中)に入るだけで、動いているアプリのファイル(作業ツリー)は変わらない。反映と重ならないよう、反映と同じ鍵 `/run/pm-deploy.lock` を取ってから取得する
- マージ前のブランチでも同じ手順で試せる(`REF` にブランチ名を入れる)

```bash
APP=$(readlink -f /opt/property-management); echo "$APP"     # /opt/pm-releases/<日時>-<版> と出ること
REF=main    # マージ前に試すなら REF=chore/local-transcribe-trial
flock -w 60 /run/pm-deploy.lock sudo -u www-data env HOME=/var/www git -C "$APP" fetch origin "$REF" || echo "NG: 取得できない(反映中なら終わってからやり直す)"
sudo -u www-data env HOME=/var/www git -C "$APP" log -1 --format='%h %ad %s' --date=iso "origin/$REF"   # 取り出す版
for f in transcribe_trial.py run-trial.sh measure-latency.sh requirements.txt; do sudo -u www-data env HOME=/var/www git -C "$APP" show "origin/$REF:scripts/transcribe-trial/$f" > "/opt/pm-transcribe/bin/$f" || echo "NG: $f"; done
ls -l /opt/pm-transcribe/bin          # 4 つあり、どれも 0 バイトでないこと
```

- `flock` が 60 秒待っても鍵を取れないときは、反映の途中。何も変えずに `NG` と出るので、反映が終わってからやり直す
- `Permission denied (publickey)` と出たら、www-data の鍵(`/var/www/.ssh/id_ed25519`)の問題。`docs/deploy.md` の「リポジトリは非公開」の項を見る
- 取り出し直すとき(ブランチに直しが入ったときなど)は、`APP=` から下をもう一度貼る(上書きされる)

### 2-3. Python の部品を入れる(本体とは別の箱)

```bash
python3 -m venv /opt/pm-transcribe/venv
nice -n 19 /opt/pm-transcribe/venv/bin/pip install --no-cache-dir -r /opt/pm-transcribe/bin/requirements.txt
/opt/pm-transcribe/venv/bin/python -c "import faster_whisper, ctranslate2; print(faster_whisper.__version__, ctranslate2.__version__)"   # 1.2.1 4.9.2
```

### 2-4. モデルを取ってくる(約 3.5GB・ここだけ外へ通信する)

```bash
sudo -u pm-transcribe env HF_HOME=/opt/pm-transcribe/hf nice -n 19 /opt/pm-transcribe/venv/bin/python -I /opt/pm-transcribe/bin/transcribe_trial.py download --model all
du -sh /opt/pm-transcribe/hf /opt/pm-transcribe/venv    # 置き場の大きさ
```

### 2-5. 試しの音声を置く

#### まず: ネットの公開音声(速さ・メモリを測る用)

商談の録音を送る前に、利用条件のはっきりした公開音声で速さとメモリを測る。VPS から直接取る(PC から送らなくてよい)。
置き場所はすべて省略せずに書いてある(`cd` しない)。

| ファイル名 | 中身 | 長さ・大きさ | 利用条件 |
|---|---|---|---|
| `sample-short.wav` | kotoba の見本音声(`kotoba-tech/kotoba-whisper-v1.0-ggml`) | 短い・約 6.6MB | Apache-2.0 |
| `test-10min.mp3` | 田山花袋『田舎教師』の朗読 第 14 章(LibriVox・archive.org) | 10 分 49 秒・約 10MB | パブリックドメイン(PDM 1.0) |
| `test-60min.mp3` | 同じ朗読の第 15・29・20 章をつないだもの | 約 61 分・約 56MB | 同上 |

```bash
B=https://archive.org/download/inakakyoshi_1311_librivox
curl -fL -o /opt/pm-transcribe/audio/sample-short.wav https://huggingface.co/kotoba-tech/kotoba-whisper-v1.0-ggml/resolve/main/sample_ja_speech.wav
curl -fL -o /opt/pm-transcribe/audio/test-10min.mp3 "$B/inakakyoshi_14_tayama_128kb.mp3"
for n in 15 29 20; do curl -fL -o "/opt/pm-transcribe/audio/part$n.mp3" "$B/inakakyoshi_${n}_tayama_128kb.mp3"; done
cat /opt/pm-transcribe/audio/part15.mp3 /opt/pm-transcribe/audio/part29.mp3 /opt/pm-transcribe/audio/part20.mp3 > /opt/pm-transcribe/audio/test-60min.mp3
rm /opt/pm-transcribe/audio/part15.mp3 /opt/pm-transcribe/audio/part29.mp3 /opt/pm-transcribe/audio/part20.mp3
chown root:pm-transcribe /opt/pm-transcribe/audio/* && chmod 640 /opt/pm-transcribe/audio/*
ls -l /opt/pm-transcribe/audio
```

- 1 人の朗読なので、**速さ・メモリ・本体への影響**を見るのに使う。会話(相づち・言い直し・2 人の声)の精度は測れない
- 朗読の原文は青空文庫(図書カード No.1668 `https://www.aozora.gr.jp/cards/000214/card1668.html`)。結果と並べると精度の目安になる
- `test-60min.mp3` は MP3 をそのまま重ねてつないだもの。結果の「音声の長さ」が約 `01:01:11` ならつながっている。短く出たら 3 つの章を 1 つずつ処理して時間を足す

#### 次に: 商談の録音(会話の精度を見る用)

- **録音は参加者の了解を取ったもの**か、社内で模擬の商談を録ったものにする(中身は個人情報として扱う)
- 社内の 2 人で商談の流れ(金額・日付・所在地・名前のやりとり)を台本どおりに 10 分ほど録ると、台本がそのまま答え合わせになる。良さそうなら 60 分の録音も。形式は m4a・mp3・wav など(スマホの録音のままでよい)
- 録音のファイルは、ファイル名に人名・社名・住所を入れない(例: `shodan-10min.m4a`)

#### A. ふだんの方法: PC から scp で送る(Tailscale を通さない)

宛先は `root@133.117.72.225`(VPS の公開の IP。`docs/deploy.md` §6.1a の手元からの反映と同じ宛先・同じ鍵)。
Windows には scp が最初から入っている。録音のあるフォルダで PowerShell を開いて:

```powershell
ssh -o ConnectTimeout=10 root@133.117.72.225 "echo ok"        # ok と出れば送れる
scp .\shodan-10min.m4a root@133.117.72.225:/opt/pm-transcribe/audio/
```

#### B. A でつながらないとき: Tailscale の宛先へ送る

A で `Connection timed out`・`Permission denied`・`Connection refused` などが出てつながらないときは、
**Tailscale の中の宛先**へ同じように送る(録音は Tailscale の暗号化された道だけを通り、インターネット上の置き場には置かない)。

1. PC で Tailscale にログインしていることを確かめる(タスクバーの Tailscale のアイコン → Connected)。社内の画面を Tailscale の入口から開けている PC なら入っている
2. Tailscale の管理画面(https://login.tailscale.com/admin/machines)の **Machines** で VPS の行を探し、`100.` で始まる IP を控える(`docs/deploy.md` §6.1 の `DEPLOY_HOST` と同じ値)
3. PowerShell で(`100.x.y.z` を控えた IP に置き換える):

```powershell
ssh -o ConnectTimeout=10 root@100.x.y.z "echo ok"              # ok と出れば送れる
scp .\shodan-10min.m4a root@100.x.y.z:/opt/pm-transcribe/audio/
```

- B でも `Permission denied` や時間切れになるときは、Tailscale の決まり(Access controls)で PC から VPS の root への SSH が許されていない。⚠ この許可が今あるかは未確認(反映の決まりは CI から反映専用ユーザーへの接続だけを書いている)。許可を足すかは別に決める
- どちらも使えないときは、録音を外部のファイル共有サービス経由で VPS に入れない(商談の中身が外に残るため)。その場合は相談する

VPS 側で(A・B どちらで送ったあとも):

```bash
chown root:pm-transcribe /opt/pm-transcribe/audio/* && chmod 640 /opt/pm-transcribe/audio/*
ls -l /opt/pm-transcribe/audio
```

## 3. 試し方

文字起こしは `run-trial.sh` が次の枠の中で動かす:

| 枠 | 中身 |
|---|---|
| メモリの上限 | `MemoryMax=1800M`・スワップ禁止(超えたら**この処理だけ**が止まる。本体は巻き込まない) |
| CPU | `CPUQuota=200%`(4 コアのうち 2 コア分まで)・スレッド 2・`nice 19`(いちばん後回し)・ディスクは空いているときだけ |
| 守り | 専用ユーザー `pm-transcribe`・**外へ通信しない**(PrivateNetwork)・本体のファイルは読めない・書けるのは results だけ |
| 本文の扱い | 文字起こしの本文は `results/` のファイル(所有者だけ読める)にだけ書く。画面・ログには数字しか出さない |

### 3-1. 本体の普段の速さ(文字起こしをしていないとき・5 分)

```bash
bash /opt/pm-transcribe/bin/measure-latency.sh before 300
```

### 3-2. 10 分の録音で 3 モデルを比べる

**画面は 1 つでよい。** コンソールは しばらくすると接続が切れる(`closed`)ので、`nohup … &` で**接続が切れても止まらない**形で裏で動かし、
結果はファイルで見る。本体の速さの測定と文字起こしを同時に始める(`<モデル>` は `small` など):

```bash
nohup bash /opt/pm-transcribe/bin/measure-latency.sh during-<モデル> 300 > /opt/pm-transcribe/results/during-<モデル>.log 2>&1 &
nohup bash /opt/pm-transcribe/bin/run-trial.sh <モデル> /opt/pm-transcribe/audio/test-10min.mp3 > /opt/pm-transcribe/results/run-<モデル>.log 2>&1 &
```

進み具合・結果(何度見てもよい。つなぎ直したあとでも見られる):

```bash
tail -12 /opt/pm-transcribe/results/run-<モデル>.log          # 「==== 結果 ====」と「終了コード=0」が出たら終わり
tail -3 /opt/pm-transcribe/results/during-<モデル>.log        # 測定(5 分)が終わるとまとめの 3 行
systemctl list-units --all 'pm-transcribe-trial-*' --no-pager  # 動いている文字起こし(無ければ 0 loaded units)
```

- **1 つずつ順番に**(同時に 2 つ動かさない)。測定の秒数は、文字起こしが終わるまでの長さを目安に(small の 10 分録音なら 150 秒くらい)
- ⚠ 2026-12-10 の実測: 配布のままの `kotoba`・`medium` は、読み込みのときに FP16 と int8 が両方メモリに載り、上限 1800M に当たって止まる(`oom-kill`)。本体は巻き込まれない。→ [7. 実測の記録](#7-実測の記録2026-12-10)

### 3-3. 60 分の録音(10 分で一番良かったモデルだけ)

10 分の結果の「1時間の録音なら」が 3 時間を超えるモデルは飛ばす。夜など使う人の少ない時間に:

```bash
nohup bash /opt/pm-transcribe/bin/run-trial.sh small /opt/pm-transcribe/audio/test-60min.mp3 > /opt/pm-transcribe/results/run-small-60.log 2>&1 &
```

途中で止めたいとき: 表示された名前で `systemctl stop pm-transcribe-trial-…`(本体には影響しない)。

速さを上げて試したいとき(精度は少し落ちる): `BEAM_SIZE=1 bash /opt/pm-transcribe/bin/run-trial.sh …`

## 4. 結果の見方

### 4-1. 数字

`run-trial.sh` の最後に出る:

- **文字起こし … 秒(音声の長さの N 倍)** — N=1.0 なら 1 時間の録音に 1 時間。**1時間の録音なら** はこの比率で見込んだ時間
- **メモリの最大** — この処理だけの最大(Python 側の計測)。**判断にはこの数字を使う**。続けて systemd が出す `Memory peak:` は、本番の VPS では実際より小さく出た(12-10 の動作確認で Python 側 616MB に対し 964K)ので使わない
- `Finished with result: oom-kill` と出たら、メモリの上限に当たって止まった = そのモデルは今の枠では無理

全部を並べる:

```bash
/opt/pm-transcribe/venv/bin/python -I /opt/pm-transcribe/bin/transcribe_trial.py summary
```

本体の速さ(`measure-latency.sh` の最後のまとめ):`中央値`・`遅い方5%`(20 回に 1 回くらいの遅さ)・`最大`・`失敗`(200 以外の応答と、途中で切れた・打ち切った回の数)を、`before` と `during-…` で比べる。

### 4-2. 中身(精度)

```bash
ls -l /opt/pm-transcribe/results
less /opt/pm-transcribe/results/<日時>-kotoba.txt
```

- 本文は個人情報。**画面のコピーをチャットや Issue に貼らない**(数字のまとめだけ共有する)
- 見るところ(商談の記録として大事なもの): **金額・日付・物件の所在(地名・番地)・人名・「はい/いいえ」の返事**。10 分の録音で、これらのうち正しく取れた数を数える
- 無音のあとに同じ文が何度も出る・関係ない文が出る(Whisper 系の「作り話」)が無いかも見る

## 5. 判断の目安

| 見るもの | 採用できる | 条件付き(夜にまとめて・長さを区切る) | 採用しない |
|---|---|---|---|
| 1 時間の録音の処理時間 | 1 時間以内(倍率 1.0 以下) | 1〜3 時間(倍率 1.0〜3.0)= 夜のうちに終わる | 3 時間を超える(倍率 3.0 超)／その日のうちに出ない |
| メモリの最大 | 1.2GB 以下 | 1.2〜1.6GB(本体の余裕を削る。同時に 1 本だけに限る) | 1.6GB 超、または oom-kill で止まった |
| 本体の応答(`during` と `before` の比較) | 中央値の増え 0.1 秒以内・遅い方5% が 1 秒未満・`失敗`=0 | 遅い方5% が 1〜2 秒(夜だけ動かすなら可) | 遅い方5% が 2 秒以上、または `失敗` が 1 以上 |
| 精度(10 分の録音) | 金額・日付・所在・人名の 9 割以上が正しい | 7〜9 割(担当が確かめる前提で直す量が多い) | 7 割未満 |

- 4 つすべてが「採用できる」か「条件付き」なら、機能の設計に進む(条件付きのものは運用の約束にする)
- 処理時間が「採用しない」でも精度が良い場合は、whisper.cpp(→ 1. の参考)で同じ試しをする価値がある
- 参考値(モデルの説明より・Apple M2 Pro): kotoba を faster-whisper で 50 分の音声 → 約 43 分。このサーバーは 2 スレッドに絞るので、**これより遅くなる前提**で見る

## 6. 消し方

```bash
systemctl list-units --all 'pm-transcribe-trial-*'      # 動いているものが無いこと(あれば systemctl stop で止める)
rm -rf /opt/pm-transcribe                                # スクリプト・部品・モデル・録音・結果をまとめて消す
userdel pm-transcribe
apt-get remove -y python3-venv python3.12-venv           # 2-1 で入れたときだけ
df -h /opt                                               # 空きが戻ったこと
```

- 本体・DB・nginx・timer には何も足していないので、消すのはこれだけ
- 結果を残したいときは、消す前に `summary` の表(数字だけ)を控える

## 7. 実測の記録(2026-12-10)

本番の VPS(4 コア・スレッド 2・上限 1800M)と、比べるための PC(同じくスレッド 2)での実測。音声は 2-5 の朗読 `test-10min.mp3`(10 分 49 秒)。
精度は青空文庫の第十四章を正解とした**文字の誤り率**(句読点・空白を除く。漢字とかな・数字の書き方の違いも誤りに数えるので厳しめ。モデルどうしを比べる物差し)。

| モデル | 場所 | 1 時間の録音なら | メモリの最大 | 本体の応答(遅い方5%) | 文字の誤り率 |
|---|---|---|---|---|---|
| small(配布のまま) | VPS | 約 13 分 | 1124MB | health 0.022→0.053 秒・login 0.033→0.033 秒・失敗 0 | — |
| small(配布のまま) | PC | 約 13 分 | 887MB | — | 20.7% |
| kotoba(配布のまま) | VPS | — | 上限 1800M で停止(読み込み時点で 1602MB) | — | — |
| medium(配布のまま) | VPS | — | 上限 1800M で停止 | — | — |
| kotoba(PC で int8 に変換したもの・761MB) | PC | 約 60 分 | 1430MB | — | 27.7% |

- PC と VPS の small の速さはほぼ同じ(倍率 0.223 と 0.224)。kotoba の VPS での速さも 1 時間の録音に約 1 時間と見込める(実測ではない)。メモリは VPS のほうが small で約 1.27 倍多く出たので、kotoba は VPS では 1.6GB 前後になる見込み(実測ではない)
- kotoba は、この朗読ではところどころ文がまるごと抜けた(例: 「話は容易にまとまった」)。朗読(明治の小説・1 人)での結果で、商談の会話での精度はまだ分からない
- int8 への変換は `ct2-transformers-converter --model kotoba-tech/kotoba-whisper-v2.0 --revision 7eb575277d18909a4af8a24e3ae8cce2e99794ae --output_dir kotoba-whisper-v2.0-ct2-int8 --copy_files tokenizer.json preprocessor_config.json --quantization int8`(transformers 4.57.6・torch CPU 版・CTranslate2 4.9.2。変換はメモリの多い PC で行う)
