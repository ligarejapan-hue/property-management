# 本番デプロイガイド

対象: Node.js（CI では Node.js 24 で検証） / PostgreSQL 15+ / Linux サーバー（または同等の PaaS）

---

## 1. リリース前チェックリスト

### 実行環境

- [ ] Node.js のバージョンが CI と揃っていること（CI では **Node.js 24** で検証。本番・検証環境は CI の Node 版数に合わせることを推奨。Next.js 16 の正確な最小要件は本ガイドでは断定しない）
  ```bash
  node --version   # CI 検証版数（Node.js 24）に合わせることを推奨。2026-10-21 のセキュリティリリース以降は v24.22.1 以上（§6.2）
  npm --version
  ```
- [ ] PostgreSQL **15 以上**であること
- [ ] 大きいPDFの自動圧縮の部品(OS パッケージ `python3-pikepdf` `python3-pil`)が入っていて、自己診断が通ること(→ [ステップ 0.5](#ステップ-05-大きいpdfの自動圧縮の部品を入れる))
  ```bash
  sudo -u www-data python3 /opt/property-management/scripts/pdf-compress.py --self-test
  # 期待: {"selfTest": "ok", "level": "jpeg85", "sandbox": "ok", "pikepdf": "8.7.1"} (pikepdf の版は環境による)
  ```

### コード・ビルド

- [ ] `npm run build` がエラー・警告ゼロで完了すること
- [ ] `npx tsc --noEmit` がエラーゼロで完了すること
- [ ] `npm run lint` が通ること
- [ ] `src/proxy.ts` が最新（`middleware.ts` が残っていないこと）

### セキュリティ

- [ ] `AUTH_SECRET` / `NEXTAUTH_SECRET` が 32 文字以上のランダム文字列であること
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```
- [ ] `DATABASE_URL` が本番 DB を指していること
- [ ] `NEXTAUTH_URL` が本番 HTTPS ドメインになっていること
- [ ] `.env` ファイルがリポジトリにコミットされていないこと（`.gitignore` 確認）
- [ ] `NODE_ENV=production` で seed を実行していること（テスト用ユーザー・サンプルデータは作成されない）
- [ ] 初期管理者の初回ログイン後にパスワードを変更済みであること（`mustChangePassword=true` で作成）

### ストレージ

- [ ] `STORAGE_BACKEND=server` に設定済みであること
- [ ] `STORAGE_SERVER_URL` / `STORAGE_SERVER_API_KEY` が設定済みであること
- [ ] ストレージ疎通確認（ステップ 5 の curl 5項目）がすべて期待通りであること

### 調査情報プロバイダ（KSJ）

- [ ] `KSJ_API_URL` が本番 GeoServer エンドポイントを指していること  
  （利用しない場合は設定不要、調査情報 providers=0 のまま動作する）

---

## 2. 本番環境で必要な環境変数

### 必須

| 変数名 | 説明 | 例 |
|--------|------|----|
| `DATABASE_URL` | PostgreSQL 接続文字列 | `postgresql://user:pass@host:5432/dbname` |
| `NEXTAUTH_SECRET` | セッション暗号化キー（32文字以上） | `openssl rand -hex 32` で生成 |
| `NEXTAUTH_URL` | アプリの公開 URL（HTTPS） | `https://your-domain.com` |
| `STORAGE_BACKEND` | ストレージ方式 | `server` |
| `STORAGE_SERVER_URL` | ストレージサーバーの Base URL | `https://files.your-domain.com` |
| `STORAGE_SERVER_API_KEY` | ストレージサーバー認証キー | ランダム文字列 |

### 推奨

| 変数名 | 説明 | デフォルト |
|--------|------|-----------|
| `STORAGE_SERVER_BUCKET` | バケット名 | `property-management` |
| `KSJ_API_URL` | 調査情報取得用 GeoServer WFS エンドポイント | 未設定（機能無効） |

### オプション

| 変数名 | 説明 | デフォルト |
|--------|------|-----------|
| `NTA_ROSENKA_API_URL` | 路線価 API（将来実装） | 未設定 |
| `ROAD_LEDGER_API_URL` | 道路台帳 API（将来実装） | 未設定 |
| `RECAPTCHA_SITE_KEY` | 広告用の公開ページ(/lp/<公開名>)の申込フォームの reCAPTCHA v3 サイトキー(HP と同じキー・2026-12-14) | 未設定(お断り文だけ出る) |
| `RECAPTCHA_SECRET_KEY` | 同じく秘密キー。2つそろったときだけ reCAPTCHA を使う | 未設定(確認せず通常の扱い+「キーなし」の印) |
| `HP_INQUIRY_SECRET` | HP(WordPress)の査定フォームの申込を受ける口(`POST /lp/hp-inquiry`)の署名の鍵(32字以上・HP の管理画面「査定依頼 → 設定 → 社内システムの鍵」で入れた値(または wp-config.php の `LIGARE_PM_INQUIRY_SECRET`)と同じ値・2026-12-23) | 未設定(口は 503=HP はあとで送り直す) |

### 開発専用（本番では設定不要）

| 変数名 | 説明 |
|--------|------|
| `NEXT_PUBLIC_USE_MOCK` | DB 未接続時のモックモード（`true` / 空） |
| `STORAGE_SERVER_URL=http://localhost:4000` | mock-storage-server 用 |

> **注意:** `SESSION_MAX_AGE`・`LOGIN_MAX_ATTEMPTS`・`LOGIN_LOCK_DURATION_MINUTES` は
> `src/lib/auth.ts` にハードコードされており、env では制御されない。
> 変更する場合はソースを直接編集すること。

---

## 3. 本番環境 設定ファイル管理方針

**方針: env はすべてサーバー上で管理し、git にはコミットしない。**

`.env` / `.env.production` はいずれも `.gitignore` で管理外となっている。  
本番環境の env はサーバー上のファイルに直接記述し、リポジトリには含めない。

### シークレット分類

| 変数名 | 分類 | 理由 |
|--------|------|------|
| `DATABASE_URL` | 🔴 シークレット | DB パスワードを含む |
| `NEXTAUTH_SECRET` | 🔴 シークレット | セッション暗号化キー（漏洩でセッション偽造可能） |
| `STORAGE_SERVER_API_KEY` | 🔴 シークレット | ストレージサーバー認証キー |
| `NEXTAUTH_URL` | 🟢 設定値 | 公開ドメイン |
| `STORAGE_BACKEND` | 🟢 設定値 | `server` 固定 |
| `STORAGE_SERVER_URL` | 🟢 設定値 | ストレージの公開エンドポイント |
| `STORAGE_SERVER_BUCKET` | 🟢 設定値 | バケット名 |
| `KSJ_API_URL` | 🟢 設定値 | 内部 GeoServer URL |
| `RECAPTCHA_SECRET_KEY` | 🔴 シークレット | reCAPTCHA の秘密キー(ログ・画面・監査に出さない) |
| `HP_INQUIRY_SECRET` | 🔴 シークレット | HP の査定フォームの申込の署名の鍵(ログ・画面・監査に出さない・HP の wp-config.php と同じ値) |
| `RECAPTCHA_SITE_KEY` | 🟢 設定値 | reCAPTCHA のサイトキー(仕組み上ページの HTML に出る) |

> 設定値も秘匿不要ではあるが、git 管理を増やすメリットより  
> **「env はすべてサーバー上」で統一する方が運用ミスが少ない**。

### 推奨管理方法（systemd）

シークレットと設定値を1ファイルにまとめる。  
ファイルは root 所有・権限 600 でサーバーに配置する。

**`/etc/property-management/app.env`**（サーバー上のみ・git 管理外）:
```dotenv
# --- シークレット ---
DATABASE_URL="postgresql://user:STRONG_PASSWORD@localhost:5432/property_management"
NEXTAUTH_SECRET="<openssl rand -hex 32 の出力>"
STORAGE_SERVER_API_KEY="<ランダム文字列>"

# --- 設定値 ---
NODE_ENV=production
NEXTAUTH_URL="https://your-domain.com"
STORAGE_BACKEND=server
STORAGE_SERVER_URL="https://files.your-domain.com"
STORAGE_SERVER_BUCKET=property-management
KSJ_API_URL="http://your-geoserver.internal/geoserver/ksj/ows"
```

配置手順:
```bash
sudo mkdir -p /etc/property-management
sudo touch /etc/property-management/app.env
sudo chmod 600 /etc/property-management/app.env
sudo chown root:root /etc/property-management/app.env
# エディタで値を入力
sudo vim /etc/property-management/app.env
```

**`/etc/systemd/system/property-management.service`**:
```ini
[Unit]
Description=Property Management App
After=network.target postgresql.service

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/property-management
EnvironmentFile=/etc/property-management/app.env
ExecStart=/usr/bin/node /opt/property-management/node_modules/.bin/next start
# ↑ node のパスは `which node` で確認すること（/usr/local/bin/node の場合もある）
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now property-management
```

> **本プロジェクトは systemd service `property-management` で運用し、PM2 は使用しない（CLAUDE.md §13）。**
> env は systemd の `EnvironmentFile`（`/etc/property-management/app.env`）から読み込む。

### NG パターン

| NG | 理由 |
|----|------|
| `.env` や `.env.production` をリポジトリにコミット | 漏洩リスク（`.gitignore` で防止済み） |
| シークレットを `NEXT_PUBLIC_` で始まる変数名に入れる | ブラウザバンドルに露出 |

> **本プロジェクトのシークレット 3 件はいずれも `NEXT_PUBLIC_` プレフィクスを持たないため、  
> クライアントバンドルには含まれない。**

---

## 4. 初回デプロイ手順

### ステップ 0: 実行環境を確認

```bash
node --version   # CI 検証版数（Node.js 24）に合わせることを推奨
npm --version
psql --version   # PostgreSQL 15 以上であること
systemctl --version | head -1
```

### ステップ 0.5: 大きいPDFの自動圧縮の部品を入れる

物件の添付(謄本以外)と貼り付けて物件化の PDF は、8MB を超えると `scripts/pdf-compress.py` で
自動で縮めて保存する(2026-10-10)。この部品は npm ではなく **OS のパッケージ**なので、npm の依存インストールでは入らない。
入っていないと 8MB を超える PDF はすべて「大きなPDFを圧縮できませんでした」で断られる(アプリは動く)。

```bash
sudo apt-get install -y python3-pikepdf python3-pil
# 部品が読み込めること(スクリプトはまだ無いので、ここでは読み込みだけ)
sudo -u www-data python3 -c "import pikepdf, PIL; print(pikepdf.__version__)"
```

⚠実際に縮めてみる自己診断は、リポジトリを取得した**後**(ステップ 2 の最後)で行う。

- Ubuntu 24.04 の `python3-pikepdf` は 8.7.1(MPL-2.0)。AGPL の MuPDF は使わない
- 使う Python を変えるときは app.env に `PDF_COMPRESS_PYTHON=/path/to/python3`(既定 `python3`)
- 一時ファイルは systemd の `PrivateTmp` の /tmp に作り、毎回消す
- **閉じ込め(2026-11-06)**: 圧縮の処理には環境変数を許可リスト(PATH・LANG・作業フォルダの HOME/TMPDIR など)だけ渡し、
  app.env の値は渡さない。読み書きはその回の作業フォルダだけ(/usr は読むだけ)に、Linux の **Landlock** で絞る
  (`scripts/pdf_sandbox.py`・root 不要)。Landlock が効かない、または版(ABI)が 3 未満(カーネル 6.2 より前=外のファイルを空にするのを止められない)のカーネルでは縮めずに失敗する(8MB を超える PDF は断られる)。
  効いているかは自己診断の `"sandbox": "ok"`、またはカーネルの `cat /sys/kernel/security/lsm` に `landlock` があることで分かる
- 1回の時間の上限は社内の添付が 2 分、お客様の提出(`/submit/`)が 60 秒
- ⚠**nginx でアプリ全体を出す構成**では、`deploy/nginx/property-management.conf.example` の
  「大きいPDFを受け取る4つの口」の location(上限 52MB・待ち 300 秒)も入れること。全体の上限 12MB・
  待ち 60 秒のままだと、大きい PDF が手前で断られるか、圧縮の順番待ちの途中で 504 になる。
  社内の画面・API を Tailscale の入口から出し、nginx では公開の道だけを出す構成(本番 2026-10)では不要

### ステップ 1: app.env を配置

「[3. 本番環境 設定ファイル管理方針](#3-本番環境-設定ファイル管理方針)」の方針に従い、  
**サーバー上の1ファイルに全 env を記述する**。`.env.example` を参考に値を設定すること。

```bash
sudo mkdir -p /etc/property-management
sudo touch /etc/property-management/app.env
sudo chmod 600 /etc/property-management/app.env
sudo chown root:root /etc/property-management/app.env
sudo vim /etc/property-management/app.env
# .env.example を参考に全変数を記入
# AUTH_TRUST_HOST は HTTPS 本番環境では不要（入れないこと）
```

### ステップ 2: リポジトリを取得・依存インストール

> 本ガイドで `www-data` として `npm` / `npx` を実行する際は、`HOME=/var/www` と
> `npm_config_cache=/var/www/.npm` を指定する（npm キャッシュは `/var/www/.npm`）。CLAUDE.md §13。
> 例: `sudo -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npm ci --include=dev`
> （DB 接続が必要な `npx prisma` / `npm run build` 等は `-E` を残して `sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm ...` とする）

> **リポジトリは非公開（2026-10-31〜）。** サーバーは www-data の読み取り専用の鍵（`/var/www/.ssh/id_ed25519`・GitHub の Deploy keys に read only で登録）で取得する。`<repository-url>` は `git@github.com:ligarejapan-hue/property-management.git`。鍵を置く前は取得できない（`could not read Username` または `Permission denied (publickey)`）。作り直すときは、鍵を作り、公開鍵だけを Deploy keys に登録し、`known_hosts` には `gh api meta` の ssh_keys の値を入れる。

```bash
sudo install -d -o www-data -g www-data /opt/property-management
sudo -u www-data env HOME=/var/www git clone <repository-url> /opt/property-management
cd /opt/property-management

# www-data の npm キャッシュディレクトリを作成（初回のみ・未作成の場合）
sudo mkdir -p /var/www/.npm
sudo chown www-data:www-data /var/www/.npm

# 依存インストール（build に devDependencies が必要。起動前に prune する → ステップ 6）
# ⚠ next build は TypeScript 型チェックを行い、typescript / @types/* や
#   ルートの vitest.config.ts（`import "vitest/config"`）の解決に devDependencies を必要とする。
#   `npm ci --omit=dev`、および NODE_ENV=production 下の素の `npm ci` はいずれも devDependencies を
#   省くため `Cannot find module 'vitest/config'` 等で build が失敗する。
#   → build 時は `npm ci --include=dev`（NODE_ENV=production でも devDependencies を明示的に含める）、
#     build 成功後に `npm prune --omit=dev` で本番依存へ戻す（ステップ 6）。
# ⚠ @tailwindcss/postcss・tailwindcss はビルド時に必要なため dependencies に入っており、prune 後も残る。
sudo -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npm ci --include=dev

# 大きいPDFの自動圧縮の自己診断(ステップ 0.5 の部品+取得したスクリプト・www-data で実際に縮める)
sudo -u www-data python3 /opt/property-management/scripts/pdf-compress.py --self-test
# 期待: {"selfTest": "ok", "level": "jpeg85", "sandbox": "ok", "pikepdf": "…"} と終了コード 0

# Prisma クライアント生成（src/generated/prisma/ に出力）
# ⚠ postinstall では自動実行されないため必須
set -a && sudo cat /etc/property-management/app.env | grep DATABASE_URL | source /dev/stdin ; set +a
sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npx prisma generate
# 期待: ✓ Generated Prisma Client into ../src/generated/prisma
```

### ステップ 3: DB マイグレーション

```bash
cd /opt/property-management

# app.env を読み込んでからマイグレーション実行
set -a && source /etc/property-management/app.env && set +a
sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npx prisma migrate deploy
# 期待: 2 migrations applied. / No pending migrations.
```

> `prisma migrate deploy` は本番向け（マイグレーション履歴のみ適用）。  
> 開発環境は `prisma migrate dev` を使用。

### ステップ 4: 管理者ユーザーを作成（初回のみ）

本番 seed では **テスト用ユーザー・サンプルデータは作成されない**。  
`NODE_ENV=production` 時の seed 挙動:

| 条件 | 動作 |
|------|------|
| `ADMIN_EMAIL` と `ADMIN_INITIAL_PASSWORD` が両方設定済み | 管理者1名を `mustChangePassword=true` で作成 |
| どちらか未設定 | ユーザー作成スキップ（マスタデータのみ投入） |

#### オプション A: seed で初期管理者を作成（推奨）

```bash
cd /opt/property-management

# ADMIN_EMAIL / ADMIN_INITIAL_PASSWORD を app.env に一時追記
sudo tee -a /etc/property-management/app.env > /dev/null <<'EOF'
ADMIN_EMAIL="admin@your-domain.com"
ADMIN_INITIAL_PASSWORD="<12文字以上の一時パスワード>"
EOF

# seed 実行
set -a && source /etc/property-management/app.env && set +a
sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm NODE_ENV=production npx tsx prisma/seed.ts
# 期待:
#   ✓ システム設定 / マスタコード / 権限テンプレート / テンプレート権限エントリ
#   ✓ 管理者ユーザー作成: admin@your-domain.com (mustChangePassword=true)
#   ✅ Seed completed successfully!

# seed 完了後: ADMIN_EMAIL / ADMIN_INITIAL_PASSWORD を app.env から削除（必須）
sudo sed -i '/^ADMIN_EMAIL=/d;/^ADMIN_INITIAL_PASSWORD=/d' /etc/property-management/app.env
sudo grep -E "ADMIN_EMAIL|ADMIN_INITIAL_PASSWORD" /etc/property-management/app.env \
  && echo "NG: 残存あり" || echo "OK: 削除済み"
```

#### オプション B: 直接 INSERT

```bash
# bcrypt ハッシュ生成
node -e "const b=require('bcryptjs'); console.log(b.hashSync('<強固なパスワード>', 12));"
```

```sql
INSERT INTO users (id, email, name, password_hash, role, is_active, must_change_password)
VALUES (
  gen_random_uuid(),
  'admin@your-domain.com',
  '管理者',
  '<上記で生成したハッシュ>',
  'admin',
  true,
  true   -- 初回ログイン時にパスワード変更を強制
);
```

### ステップ 5: ストレージ疎通確認

**サービス起動前に**ストレージサーバーとの疎通を確認する。  
`STORAGE_SERVER_URL` / `STORAGE_SERVER_API_KEY` は実際の値に置き換えること。

```bash
STORAGE_URL="https://files.your-domain.com"
API_KEY="your-api-key"
BUCKET="property-management"

# ① upload (PUT /upload)
echo "test content" > /tmp/storage-test.txt
curl -fs -X PUT "${STORAGE_URL}/upload" \
  -H "Authorization: Bearer ${API_KEY}" \
  -F "file=@/tmp/storage-test.txt;type=text/plain" \
  -F "key=__healthcheck/test.txt" \
  -F "bucket=${BUCKET}" | tee /tmp/storage-result.json
# 期待: {"url":"...","key":"..."}  HTTP 200

# ② getUrl (GET /url)
curl -fs "${STORAGE_URL}/url?key=__healthcheck%2Ftest.txt&bucket=${BUCKET}" \
  -H "Authorization: Bearer ${API_KEY}"
# 期待: {"url":"..."} HTTP 200

# ③ ファイル直接取得（① の url で）
FILE_URL=$(cat /tmp/storage-result.json | grep -o '"url":"[^"]*"' | cut -d'"' -f4)
curl -fs "${FILE_URL}" -o /dev/null -w "file GET: %{http_code}\n"
# 期待: 200

# ④ delete (DELETE /delete)
curl -fs -X DELETE "${STORAGE_URL}/delete" \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Content-Type: application/json" \
  -d "{\"key\":\"__healthcheck/test.txt\",\"bucket\":\"${BUCKET}\"}"
# 期待: {"deleted":true} または HTTP 404（両方 OK）

# ⑤ 不正 API キー → 401
curl -o /dev/null -w "auth check: %{http_code}\n" \
  -X PUT "${STORAGE_URL}/upload" \
  -H "Authorization: Bearer wrong-key" \
  -F "file=@/tmp/storage-test.txt" -F "key=test" -F "bucket=${BUCKET}"
# 期待: 401
```

いずれかが失敗した場合はストレージサーバーのログを確認し、解消してからビルドを進めること。

### ステップ 6: プロダクションビルド

```bash
cd /opt/property-management
set -a && source /etc/property-management/app.env && set +a
sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npm run build
# 期待:
#   ✓ Compiled successfully
#   警告ゼロ
#   ƒ Proxy (Middleware) が表示されること

# build 成功後: devDependencies を落として本番依存へ戻す
# next / @prisma/client は dependencies のため prune 後も残る（起動に必要なものは消えない）
sudo -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npm prune --omit=dev
# 確認: next / @prisma/client が残っていること
sudo -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npm ls next @prisma/client --omit=dev --depth=0
```

### ステップ 7: systemd サービス起動

```bash
# node のフルパスを確認してからサービスファイルを作成
NODE_BIN=$(which node)
echo "node: ${NODE_BIN}"   # /usr/bin/node または /usr/local/bin/node

sudo tee /etc/systemd/system/property-management.service > /dev/null << EOF
[Unit]
Description=Property Management App
After=network.target postgresql.service

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/property-management
EnvironmentFile=/etc/property-management/app.env
ExecStart=${NODE_BIN} /opt/property-management/node_modules/.bin/next start
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable property-management
sudo systemctl start property-management

# 起動確認（3秒待って確認）
sleep 3
sudo systemctl status property-management --no-pager
# 期待: Active: active (running)

sudo journalctl -u property-management -n 10 --no-pager
# 期待: ✓ Ready in Xms
```

### ステップ 8: ストレージ移行（既存 local データがある場合のみ）

```bash
# 既存の public/uploads/ ファイルをサーバーストレージに移行
cd /opt/property-management
set -a && source /etc/property-management/app.env && set +a
npm run storage:migrate
```

> 移行後は app.env の `STORAGE_BACKEND=local` を `server` に変更し、サービスを再起動。
> ```bash
> sudo systemctl restart property-management
> ```

---

## 5. 本番確認項目

デプロイ後に以下を順に確認する。

### 基本動作

- [ ] `https://your-domain.com/login` にアクセスできること
- [ ] admin ユーザーでログインできること
- [ ] `/properties` 物件一覧が表示されること
- [ ] ログアウトが正常に機能すること

### CRUD

- [ ] 物件の新規登録ができること（CSV import または手動）
- [ ] 物件詳細を開けること
- [ ] フィールド編集（PATCH: version 付き）が正常に保存されること
- [ ] 変更ログ（`/api/properties/[id]/change-logs`）に記録されること

### ファイルアップロード

> 前提: ステップ 5 のストレージ疎通確認（curl 5項目）が完了していること

- [ ] 写真アップロードが成功し、`STORAGE_SERVER_URL` のファイルとして保存されること
- [ ] 添付ファイルアップロードが成功すること
- [ ] アップロードした画像が画面上で表示されること（`url` フィールドが到達可能な URL であること）
- [ ] delete 後に画像 URL にアクセスすると 404 になること

### import

- [ ] CSV import（`/import`）でプレビュー・取込ができること
- [ ] 登記PDF import（`/import/registry-pdf`）で parse・取込ができること
  - `realEstateNumber` / `lotNumber` / `landCategory` / `area` が取得できること

### 調査情報（KSJ を設定した場合）

- [ ] 物件に座標（gpsLat / gpsLng）を設定した状態で investigation を実行
- [ ] `providers` に `ksj-zoning: success` が返ること
- [ ] confirm で DB に反映されること（`zoningDistrict` 等のフィールド）

### 調査情報の自動取得（2026-11-14〜）

- 本番で `REINFOLIB_API_KEY` があると、サーバーの中の見回り(`src/lib/investigation/auto-fetch.ts`・起動の1分後から)が**調査情報を一度も取っていない物件**を1件ずつ順に取る。作成の新しい順なので、新しく作った物件はすぐ入る。取得済み・確認済み・失敗した物件には触らない(取得中のまま15分以上止まった物件だけ取り直す)。
- 間隔: 1件取ったら3秒・対象が無ければ1分・不動産情報ライブラリが応答しなければ30分休む。結果は手動の「取得」と同じ「要確認」で、調査情報の記録に「自動取得」の印が付く(実行者=物件を作った人)。
- 「確認済みにする」の操作は無い(2026-11-14 発注者「自動取得をするので確認済みボタンは不要」・品質チェックの「調査情報が未確認」も廃止)。取得した用途地域・建蔽率・容積率は、物件の欄(販売図面に出る欄)が**空のときだけ**写す(手動の取得も同じ・人が入れた値は上書きしない)。
- timer・合言葉・migration は不要(反映すると動く)。止める: app.env に `INVESTIGATION_AUTO_FETCH=off` を足して flock 付き restart。
- 進み具合: `journalctl -u property-management | grep investigation-auto`(失敗と休みだけを出す)／残りの件数は `property_investigations` に行の無い物件(保管を除く)を数える。

### DM判断の自動仕分け（2026-11-14〜）

- migration `20261114000000_property_dm_owner_pending`(列 `properties.dm_owner_pending` を足すだけ+「所有者あり・未判断・保管していない」物件に印を立てる UPDATE。今ある行は false で足し、そのあと既定を true にする=これから作る物件は印ありで始まる)。人が DM判断を選ぶ(ワンタッチ・まとめて変更・物件の編集)と印を下ろす。戻すとき=この列を DROP(DM判断の値は残る)。
- サーバーの中の見回り(`src/lib/dm-owner-judge/sweeper.ts`・起動の90秒後から・仕事があれば5秒・無ければ1分おき):
  1. 所有者が入っていない物件(保管を除く): 送付可→未判断に戻して印を立てる/未判断→印だけ/印のある送付不可→印を下ろす
  2. 印があって所有者が入った物件: 業者と同じ名前・同じ所有者がほかの物件で送付可・同じくほかの物件で送付不可・DMを断った/宛先不明(解除していないもの)のどれかに当たれば送付不可、どれにも当たらなければ送付可。印を下ろす
  - 誰かが物件を編集中なら書かずに次へ。謄本の名義の確認が済んでいない物件は仕分けない。変更履歴は「自動」。
- 所有者が入っていない物件は、ワンタッチ・まとめて変更・物件の編集のどれでも「送付可」にできない(422 `NO_OWNER_DM_SEND`)。
- 品質チェックの「登記未取得なのにDM送付可」は廃止し、「所有者が入っていないのにDM送付可」(エラー)に置き換えた。
- 止める: app.env に `DM_OWNER_AUTO=off` を足して flock 付き restart。進み具合: `journalctl -u property-management | grep dm-owner-auto`(書いた回だけ件数を出す)。

### 謄本の名義の確認: システムにだけいる人を自動で外す（2026-11-15〜）

- 発注者決定(11-10 の「外さない」を変更): 名義違いのうち、謄本の人が全員システムにいてシステムにだけ余分な人がいる形(違いの種類が「人数が違う(システムが多い)」だけ)は、余分な人を物件から自動で外す。外し方は「謄本の名義に直す」と同じ(つながりだけ外す・所有者の情報は残る・変更履歴は「自動」・取込記録は「謄本にいない人を自動で外す」・実行者は謄本を添付した人)。
- 動くとき: 比べる回(夜 2〜5時の自動・画面の「まだ比べていない物件を比べる」)で「違う」になったとき(謄本にだけいる人の自動の登録のあと)+前に比べ終えた判断待ちを1回10件まで。外したら比べ直して「同じ」になり、DM判断の自動仕分けに回る。
- 外さないとき(印 `autorm` を付けて同じ謄本のあいだは試さない): 外す人に物件のメモがある/添付した人に権限・担当範囲が無い/途中で所有者・謄本が変わった/「このままでよい」/一度同じになったあとに人がつなぎ直した人。
- migration・env なし。

### 管理機能

- [ ] Admin → ユーザー管理で一覧・詳細が表示されること
- [ ] Admin → 権限テンプレートが表示されること
- [ ] Admin → 監査ログが記録・表示されること
- [ ] field_staff アカウントで `/admin` が 403 になること（権限分離）

### セキュリティ

- [ ] 未認証で `/properties` にアクセスすると `/login?callbackUrl=...` にリダイレクトされること
- [ ] `_rawTextPreview` フィールドが API レスポンスに含まれないこと
  ```bash
  curl -X POST https://your-domain.com/api/import/registry-pdf/parse \
    -H "Cookie: <session>" -F "file=@test.pdf" | grep rawTextPreview
  # 出力なしであること
  ```

---

## 6. 既存 VPS への差分適用（アップデート手順）

初回デプロイ済みの VPS にコード変更を反映する場合:

```bash
cd /opt/property-management

# 1. 最新コードを取得
sudo -u www-data git pull origin main

# 2. 依存を再インストール（build に devDependencies が必要。NODE_ENV=production でも明示的に含める）
# www-data の npm キャッシュディレクトリを作成（未作成の場合）
sudo mkdir -p /var/www/.npm
sudo chown www-data:www-data /var/www/.npm
sudo -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npm ci --include=dev

# 3. Prisma クライアント再生成（スキーマ変更がある場合）
set -a && source /etc/property-management/app.env && set +a
sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npx prisma generate

# 3.5 DB のバックアップ（migration がある反映では必須。足すだけの migration でも取る）
#     root のシェルで実行する。詳しくは下の「migration の前のバックアップ」。失敗したらここで止める。
sudo -u www-data git diff --name-only ORIG_HEAD HEAD -- prisma/migrations   # 何か出たら migration あり
install -d -m 700 -o root -g root /var/backups/property-management/pre-migration
OUT=/var/backups/property-management/pre-migration/db-$(date +%Y%m%d-%H%M%S).dump
( umask 077; pg_dump "${DATABASE_URL%%\?*}" -Fc --no-owner --no-privileges -f "$OUT" ) \
  && pg_restore --list "$OUT" > /dev/null \
  && ls -lh "$OUT"

# 4. マイグレーション（スキーマ変更がある場合）
sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npx prisma migrate deploy

# 5. 再ビルド（メモリ 4GB の VPS では既定のヒープ上限だと型チェックで「heap out of memory」になるため 3GB を指定）
sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm NODE_OPTIONS=--max-old-space-size=3072 npm run build

# 6. devDependencies を落として本番依存へ戻す（next / @prisma/client は dependencies のため残る）
sudo -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npm prune --omit=dev

# 7. 大きいPDFの自動圧縮の部品(OS パッケージ・npm では入らない)と自己診断
#    ⚠この機能を含む版へ初めて上げるときは必須(入っていないと 8MB 超の PDF がすべて断られる)。
#    入っていれば apt は何もしない。自己診断は毎回流してよい(数秒)。
#    nginx でアプリ全体を出す構成なら、nginx の見本の「大きいPDFを受け取る4つの口」も反映する(ステップ 0.5 の注)。
sudo apt-get install -y python3-pikepdf python3-pil
sudo -u www-data python3 /opt/property-management/scripts/pdf-compress.py --self-test
# 期待: {"selfTest": "ok", "level": "jpeg85", "sandbox": "ok", "pikepdf": "…"} と終了コード 0

# 8. サービス再起動
sudo systemctl restart property-management
sudo systemctl status property-management --no-pager
```

> **migration の前のバックアップ（ユーザー指示 2026-11-01）**: migration がある反映では、`prisma migrate deploy` の直前に手順 3.5 を流す。**足すだけの migration でも省略しない**。毎日 03:30 の自動の控えでは代えない（その時点からの更新が戻せないため）。
>
> - `pg_dump` か `pg_restore --list` が失敗したら、`migrate deploy` へ進まない。原因を直してから取り直す。ここまでなら本番は旧プロセスのまま動いている。
> - `DATABASE_URL` の `?schema=...` は `pg_dump` が受け付けないので `${DATABASE_URL%%\?*}` で切る。`scripts/backup-db.sh` は `?schema=` 付きの URL では失敗するので、この手順では使わない。
> - 控えには個人情報がすべて入る。root だけが読める場所に置き、手元に持ち出さない。この控えは社外へは送られない。
> - 残すのは新しい 3 世代。消すのは反映の確認が終わってから: `ls -1t /var/backups/property-management/pre-migration/db-*.dump | tail -n +4 | xargs -r rm --`
> - 戻すときは **ユーザーの明示指示があるときだけ**。控えより後の更新は消えるので、まず §8 のコードだけ戻す方法を検討する。今の DB に上書きしない（`pg_restore --clean` は控えに無い新しい表を消さず、途中で失敗すると新旧が混ざる）。`scripts/restore-db.sh` は `.sql.gz` 用なので、この控えには使えない。次の順で、空の DB に戻してから入れ替える（`<今のDB名>` `<アプリのDBユーザー>` は `DATABASE_URL` のもの）:
>   1. `sudo -u postgres createdb -O <アプリのDBユーザー> pm_restore`
>   2. `pg_restore --exit-on-error --single-transaction --no-owner --no-privileges -d "<DATABASE_URL の DB名を pm_restore にし、? 以降を除いたもの>" <控え>`（失敗しても今の DB は変わらない。アプリのDBユーザーで接続するので、表の持ち主もそのユーザーになる）
>   3. `sudo systemctl stop property-management`
>   4. `sudo -u postgres psql -c 'ALTER DATABASE "<今のDB名>" RENAME TO pm_before_restore' -c 'ALTER DATABASE pm_restore RENAME TO "<今のDB名>"'`（`pm_before_restore` は確認が済むまで消さない）
>   5. コードを控えの時点の版へ戻す（§8）。`sudo systemctl start property-management`
>
> **注意（build と devDependencies）**: `next build` は TypeScript 型チェックを行い、`typescript` / `@types/*`
> やルートの `vitest.config.ts`（`import "vitest/config"`）の解決に **devDependencies を必要とする**。
> このため build 時は **`npm ci --include=dev`** で入れる。`app.env` を source 済みの環境では
> `NODE_ENV=production` により素の `npm ci`／`npm ci --omit=dev` が devDependencies を省くため、
> **必ず `--include=dev` を付ける**こと。**build 成功後に `npm prune --omit=dev`** で本番依存へ戻す。
> `next` / `@prisma/client` は `dependencies` のため prune 後も残る。
> （`@tailwindcss/postcss` / `tailwindcss` も build 時必須だが `dependencies` 側にあるため prune の影響を受けない。）

### 6.0a お客様の書類提出（`/submit/`）を初めて反映するとき

migration `20261102100000_add_deal_doc_links`（表を 3 つ足すだけ）があるので、手順 3.5 のバックアップを取る。環境変数と nginx は**ユーザーが承認・実施する**。

1. **環境変数**: `DEAL_DOC_LINK_SECRET`（32 文字以上・`openssl rand -base64 32` で作る）を `/etc/property-management/app.env` に足して再起動する。無いあいだは提出のページが 404 で、発行もできない（既定の鍵は持たない）。変えると発行済みのリンクはすべて使えなくなる。
2. **nginx**: 公開ホストの vhost に、`deploy/nginx/property-management.conf.example` の `/submit/` の 2 つの location と、80 番側の 1 つを足す。`nginx -t` のあと `systemctl reload nginx`。
3. **確かめる**（`<token>` は 有効なリンクのトークン。`--path-as-is` で `..` をそのまま送る）。ログに残さないよう、トークンはシェルの履歴に残さない:
   ```bash
   B=https://app.ligarejapan.com
   curl -s -o /dev/null -w '%{http_code}\n' "$B/submit/<token>"                                   # 200
   curl -sI "$B/submit/<token>" | grep -iE 'referrer-policy|x-robots-tag|content-security-policy|nosniff|cache-control'
   curl -s -o /dev/null -w '%{http_code}\n' "$B/submit/abc"                                       # 404
   curl -s -o /dev/null -w '%{http_code}\n' "$B/submit/"                                          # 404
   curl -s -o /dev/null -w '%{http_code}\n' --path-as-is "$B/submit/<token>/../../api/health"     # 404
   curl -s -o /dev/null -w '%{http_code}\n' --path-as-is "$B/api/health/..%2f..%2fsubmit/<token>" # 404
   curl -s -o /dev/null -w '%{http_code}\n' --path-as-is "$B/submit/<token>/%2e%2e/upload"        # 404
   curl -s -o /dev/null -w '%{http_code}\n' --path-as-is "$B/submit/<token>%2Fupload"             # 404
   curl -s -o /dev/null -w '%{http_code}\n' "$B/api/deals"                                        # 404
   curl -s -o /dev/null -w '%{http_code}\n' "$B/uploads/probe"                                    # 404
   ```
- 届いたファイルは保存先の `deals/<取引>/submissions/` に入り、`/uploads` からは開けない。保存ファイルの社外控えの対象に入る。
- 届いたファイルは自動では消えない。`deal_doc_files.review_state` と `review_state_at` に状態が残る。

### 6.0b お客様の書類提出で大きい PDF を縮める（2026-11-06）を反映するとき

アプリは 8MB を超える PDF を 30MB まで受け取り、社内の添付と同じ部品（`scripts/pdf-compress.py`）で 8MB を目標に縮める。縮めても届かなければ 20MB までは元のまま保存する。migration・環境変数はない。**nginx はユーザーが実施する**（どちらを先にしても壊れない。nginx が 10m のままなら、8MB を超える PDF が今までどおり断られるだけ）。

1. **nginx**: 公開ホストの vhost の `/submit/` の正規表現の location で、`client_max_body_size 10m;` を `32m;` に、`proxy_read_timeout`・`proxy_send_timeout` を `60s` から `300s` にする（`deploy/nginx/property-management.conf.example` と同じ）。`nginx -t` のあと `systemctl reload nginx`。
2. **確かめる**: お客様のページから 8MB を超える PDF を1つ送り、社内の取引の画面で届いたファイルが 8MB 以下になっていること。圧縮が混んでいれば「いま混み合っています」と出る（社内の添付と席を分け合う）。

### 6.0c 物件の写真の共有リンク（`/photos/`・2026-12-09）を初めて反映するとき

migration `20261210000000_property_photo_shares`（表を 2 つ足すだけ）があるので、手順 3.5 のバックアップを取る。写真タブの「まとめてダウンロード」は社内の入口なので、反映だけで使える。共有リンクには次の環境変数と nginx が要る。**どちらもユーザーが承認・実施する**（どちらを先にしても壊れない。揃うまでは写真タブに「設定がまだ済んでいない」と出て、リンクを作れない）。

1. **環境変数**: `PROPERTY_PHOTO_SHARE_SECRET`（32 文字以上・`openssl rand -base64 32` で作る・**お客様の書類提出の `DEAL_DOC_LINK_SECRET` とは別の値**）を `/etc/property-management/app.env` に足して再起動する。無いあいだは共有のページが 404 で、作ることもできない（既定の鍵は持たない）。変えると作ったリンクはすべて使えなくなる。
2. **nginx**: 公開ホストの vhost に、`deploy/nginx/property-management.conf.example` の `/photos/` の 2 つの location（443 側）と、80 番側の 1 つを足す。`nginx -t` のあと `systemctl reload nginx`。ZIP は流しながら送るので `proxy_buffering off`・待ち時間 300 秒。
3. **確かめる**（`<token>` は写真タブで作った有効なリンクのトークン。`--path-as-is` で `..` をそのまま送る）。トークンはシェルの履歴に残さない:
   ```bash
   B=https://app.ligarejapan.com
   curl -s -o /dev/null -w '%{http_code}\n' "$B/photos/<token>"                                    # 200
   curl -sI "$B/photos/<token>" | grep -iE 'referrer-policy|x-robots-tag|content-security-policy|nosniff|cache-control'
   curl -s -o /dev/null -w '%{http_code}\n' "$B/photos/<token>/t/1"                                # 200
   curl -s -o /dev/null -w '%{http_code}\n' "$B/photos/<token>/zip"                                # 200
   curl -s -o /dev/null -w '%{http_code}\n' "$B/photos/abc"                                        # 404
   curl -s -o /dev/null -w '%{http_code}\n' "$B/photos/"                                           # 404
   curl -s -o /dev/null -w '%{http_code}\n' "$B/photos/<token>/t/0"                                # 404
   curl -s -o /dev/null -w '%{http_code}\n' --path-as-is "$B/photos/<token>/../../api/health"      # 404
   curl -s -o /dev/null -w '%{http_code}\n' --path-as-is "$B/photos/<token>/%2e%2e/zip"            # 404
   curl -s -o /dev/null -w '%{http_code}\n' --path-as-is "$B/photos/<token>%2Fzip"                 # 404
   curl -s -o /dev/null -w '%{http_code}\n' "$B/uploads/probe"                                     # 404
   ```
- 相手に渡す写真は、配るたびに位置情報などを外している（保存してある写真は元のまま）。保存してある写真の位置情報は、保存のときには外していない。
- 開かれた回数・保存された回数は `property_photo_shares.view_count`・`download_count` に数えるだけで、相手の IP などは残さない。

### 6.0e 「間取り・3D」の公開リンク（`/rooms/`・2026-12-19）を初めて反映するとき

migration `20261219000000_property_room_shares`（表を 1 つ足すだけ）があるので、手順 3.5 のバックアップを取る。公開リンクには次の環境変数と nginx が要る。**どちらもユーザーが承認・実施する**（どちらを先にしても壊れない。揃うまでは「間取り・3D」タブに「設定が済んでいない」と出て、リンクを作れない）。

1. **環境変数**: `PROPERTY_ROOM_SHARE_SECRET`（32 文字以上・`openssl rand -base64 32` で作る・**写真の共有リンクの `PROPERTY_PHOTO_SHARE_SECRET` とは別の値**＝2026-12-19 発注者「新しい鍵を作る」）を `/etc/property-management/app.env` に足して再起動する。無いあいだは公開ページが「使えません」で、作ることもできない（既定の鍵は持たない）。変えると作ったリンクはすべて使えなくなる。相手に渡す URL の頭は、写真の共有リンクと同じ「追跡用URL」（`sale_dm_config.tracking_base_url`）。
2. **nginx**: 公開ホストの vhost に、次の 4 つを足す。`nginx -t` のあと `systemctl reload nginx`。
   - `deploy/nginx/property-management.conf.example` の `/rooms/` の 2 つの location（443 側）と、80 番側の 1 つ。動画・3D は少しずつ流すので `proxy_buffering off`・待ち時間 300 秒。
   - 443 側に、画面の部品（Next の `/_next/static/`）を読む location（公開ページは Next の画面で、3D を回すプログラムをここから読む・2026-12-19 発注者「読めるようにする」）。中身は公開しているリポジトリから作ったプログラムだけで、物件やお客様のデータは入っていない。公開ページは `Referrer-Policy: no-referrer` なので、ここへの読み込みにトークンは載らない:
     ```nginx
     location ^~ /_next/static/ {
         add_header X-Content-Type-Options "nosniff" always;
         add_header Cache-Control          "public, max-age=31536000, immutable" always;
         proxy_pass         http://127.0.0.1:3000;
         proxy_http_version 1.1;
         proxy_set_header   Host              $host;
         proxy_set_header   X-Forwarded-Proto $scheme;
     }
     ```
3. **確かめる**（`<token>` は「間取り・3D」タブで作った有効なリンクのトークン・`<id>` はそのページに出ている写真の ID。トークンはシェルの履歴に残さない）:
   ```bash
   B=https://app.ligarejapan.com
   curl -s -o /dev/null -w '%{http_code}\n' "$B/rooms/<token>"                                   # 200
   curl -sI "$B/rooms/<token>" | grep -iE 'referrer-policy|x-robots-tag|cache-control'           # no-referrer・no-store
   curl -s -o /dev/null -w '%{http_code}\n' "$B/rooms/<token>/t/<id>"                           # 200
   curl -s -o /dev/null -w '%{http_code}\n' "$B/rooms/abc"                                       # 404
   curl -s -o /dev/null -w '%{http_code}\n' "$B/rooms/"                                          # 404
   curl -s -o /dev/null -w '%{http_code}\n' --path-as-is "$B/rooms/<token>/../../api/health"     # 404
   curl -s -o /dev/null -w '%{http_code}\n' --path-as-is "$B/rooms/<token>%2Ff%2F<id>"           # 404
   curl -s -o /dev/null -w '%{http_code}\n' "$B/login"                                           # 404(社内の画面は今までどおり出さない)
   ```
   スマホで公開ページを開き、間取り図・写真・動画・「3D で見る」が表示されること（3D が出ないときは `/_next/static/` の location を見直す）。
- 写真と間取り図の画像は、配るたびに位置情報などを外している（保存してあるものは元のまま）。動画は入れるときに撮った場所を消してある。元の PDF・USDZ は出さない。
- 開かれた回数は `property_room_shares.view_count` に数えるだけで、相手の IP などは残さない。

### 6.0d 80 番（http → https の転送だけ）のアクセスログを止める（2026-12-09）

本番の公開ホストでは、http（80 番）で来たものを、アドレスに関係なくまとめて https へ転送している（`return 301`）。このとき 80 番側のアクセスログには、転送の前の URL（公開のリンクのトークンを含む）が残りうる。80 番は転送するだけなので、**アクセスログを丸ごと止める**（エラーログは残す）。アプリの反映は要らない。**本番の nginx の変更はユーザーが行う。**

1. **控え**: `cp -a /etc/nginx/sites-available/app.ligarejapan.com /root/app.ligarejapan.com.bak-$(date +%Y%m%d-%H%M%S)`
2. **書き換え**: 公開ホストの 80 番の `server { … }`（`listen 80` か `listen <IP>:80` と `server_name app.ligarejapan.com` を持つほう）の `server_name` の行のすぐ下に、1 行 `access_log off;` を足す（`deploy/nginx/property-management.conf.example` の 80 番の server と同じ）。443 番の server には足さない。`error_log` の行は足さない・消さない。
3. **確かめる**: `nginx -t` が通ったら `systemctl reload nginx`。通らなければ控えに戻す（reload しない）。
   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' http://app.ligarejapan.com/photos/probe   # 301(今までどおり転送する)
   curl -s -o /dev/null -w '%{http_code}\n' https://app.ligarejapan.com/robots.txt    # 200(443 番は今までどおり)
   ```
   http に1回アクセスしたあと、80 番の server が書いていたアクセスログ（`access_log` の指定が無ければ `/var/log/nginx/access.log`）の行数が増えないこと。
- すでに残っている分は、logrotate（`/etc/logrotate.d/nginx`）の日数が過ぎると消える。すぐ消したいときは、その日数より前のファイルも含めて、ユーザーの判断で消す。
- 443 番の公開のリンク（`/t/`・`/u/`・`/submit/`・`/photos/`・`/lp-assets/`）は、location ごとに `access_log off` でもともと残さない（このファイルの 443 番の server を参照）。

**Google Search Console の所有確認（2026-12-07）**: 公開ホストの 443 番の server に `location = /google49d5719088806abf.html`（決まった1行を `return 200` で返す）がある。Search Console の「HTML ファイル」の確認方法がこの URL を見る。消すと所有確認が外れるので、消すときは Search Console 側で確認方法を変えてから。中身は `deploy/nginx/property-management.conf.example` と同じ。

### 6.1 GitHub Actions からの反映（`.github/workflows/deploy.yml`）

§6 の手順を 1 本のスクリプト（`deploy/vps/pm-deploy.sh`）にまとめ、GitHub Actions の手動起動から実行できるようにしたもの。**Claude Code の本番反映は §6.1a の手元の反映スクリプトで行う（2026-11-03 のユーザー指示）。** この経路はユーザーが画面から起動するためのもの。2 つの経路は VPS の同じ鍵 `/run/pm-deploy.lock` で排他し、どちらの経路でも同時に 1 本だけ動く。§6 は手順の中身の説明。

**しくみ**

```
起動（Actions の画面 or Claude Code が REST API で起動）
  → main の最新 commit の CI（ci / db-integration）が成功しているか確認（未成功なら中止）
  → GitHub の実行環境が一時的に Tailscale に参加（tag:ci）
  → tailnet 経由で VPS の反映専用ユーザー deploy に SSH
  → 強制コマンド pm-deploy-ssh が引数を検査し、sudo で pm-deploy だけを実行
  → git fetch → fast-forward → npm ci --include=dev → prisma generate →（migration 確認 or 実行）→ build → prune → 再起動 → 応答確認（`/api/health` が 200）
```

- **起動してよいのはユーザーが本番反映を明示指示したときだけ**（CLAUDE.md §13）。push・PR では動かない。
- SSH をインターネットに開けない（Tailscale 内だけで接続）。
- deploy ユーザーは `pm-deploy` 以外を実行できない（authorized_keys の `command=` と sudoers で二重に制限）。
- migration は既定で流さない。未適用の migration があると、build と再起動の前に止まる（`migrate` を有効にして起動し直す）。
- **`pm-deploy` は DB のバックアップを取らない。** `migrate` を有効にして起動する前に、§6 の手順 3.5 のバックアップを VPS で取る（足すだけの migration でも取る）。
- リポジトリを非公開にした 2026-10-31 以降も、2026-11-03 の反映（`ce46459d`→`b3e4abe5`）で動いた（Environment の secrets も使えた）。
- 鍵 `/run/pm-deploy.lock` が取れないとき（手元の反映スクリプトが動いているとき）は、何も変えずに「別の反映が実行中です」で止まる。相手が終わってから起動し直す。
- Actions のログは外に出してよい形に保つ（公開だった時期の決まりを続ける）。ログには工程名と結果だけを出し、各コマンドの出力は VPS の `/var/log/pm-deploy/<日時>.log`（root のみ）に残す。失敗時はそのファイルを見る。
- 失敗時はサービスを再起動しない。ただし build 後（再起動・応答確認）で失敗した場合は、§6・§8 を見て手で確認する。

#### 一回だけの準備

**A. Tailscale（管理画面）**

1. Access controls（ポリシー）に、CI 用のタグと、CI から VPS の SSH への接続許可を足す。`<VPS のタグ or ホスト>` は今の VPS の指定に合わせる。
   ```jsonc
   "tagOwners": {
     "tag:ci": ["autogroup:admin"]
   },
   "grants": [
     { "src": ["tag:ci"], "dst": ["<VPS のタグ or ホスト>"], "ip": ["tcp:22"] }
   ]
   ```
   （ポリシーが `acls` 形式なら `{ "action": "accept", "src": ["tag:ci"], "dst": ["<VPS のタグ or ホスト>:22"] }`）
2. Settings → OAuth clients（Trust credentials）で OAuth クライアントを作る。権限は **Keys → Auth Keys（write）** と **Devices → Core（write）**、どちらもタグは **tag:ci**（Auth Keys が無いと参加用の鍵を作れず、Actions のログに `404 not found` が出る）。OAuth クライアントは後から権限を変えられないので、足りなければ作り直して secrets を差し替え、古い方を Revoke する。表示される Client ID と Secret を控える（Secret は一度しか表示されない）。

**B. VPS**

```bash
# 反映専用ユーザー（ログインシェルあり・パスワードなし）
sudo adduser --disabled-password --gecos "" deploy

# スクリプトを root 所有で置く（リポジトリ内のファイルは直接 sudo で実行しない）
sudo install -o root -g root -m 755 /opt/property-management/deploy/vps/pm-deploy.sh     /usr/local/sbin/pm-deploy
sudo install -o root -g root -m 755 /opt/property-management/deploy/vps/pm-deploy-ssh.sh /usr/local/sbin/pm-deploy-ssh

# sudo で許すのは pm-deploy だけ
echo 'deploy ALL=(root) NOPASSWD: /usr/local/sbin/pm-deploy' | sudo tee /etc/sudoers.d/pm-deploy
sudo chmod 440 /etc/sudoers.d/pm-deploy
sudo visudo -cf /etc/sudoers.d/pm-deploy   # 期待: parsed OK

# 反映専用の鍵を作る（VPS 上で作り、秘密鍵は GitHub の Secret に入れたら消す）
sudo -u deploy ssh-keygen -t ed25519 -N "" -C "github-actions-deploy" -f /home/deploy/deploy_key
sudo -u deploy install -m 700 -d /home/deploy/.ssh
echo "command=\"/usr/local/sbin/pm-deploy-ssh\",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty $(sudo cat /home/deploy/deploy_key.pub)" \
  | sudo -u deploy tee /home/deploy/.ssh/authorized_keys
sudo chmod 600 /home/deploy/.ssh/authorized_keys

# GitHub の Secret に入れる値を表示（このあと C で登録）
sudo cat /home/deploy/deploy_key                                   # → DEPLOY_SSH_KEY
ssh-keyscan -t ed25519 <VPS の Tailscale IP（100.x.y.z）> 2>/dev/null   # → DEPLOY_KNOWN_HOSTS

# 登録が済んだら秘密鍵を VPS から消す
sudo rm /home/deploy/deploy_key /home/deploy/deploy_key.pub
```

- sshd で `AllowUsers` / `AllowGroups` を使っている場合は deploy を足して `sudo systemctl reload ssh`。
- 動作確認（VPS 上で）: `sudo -u deploy sudo -n /usr/local/sbin/pm-deploy --status` → `version: <hash>` と `service: active`。

**C. GitHub（Settings → Environments）**

1. Environment `production` を作る（保護ルールは付けない。付けると承認待ちで止まり、Claude Code から起動できない）。
2. `production` の Environment secrets に 5 つ登録する:

| 名前 | 値 |
|------|-----|
| `TS_OAUTH_CLIENT_ID` | A-2 の Client ID |
| `TS_OAUTH_SECRET` | A-2 の Secret |
| `DEPLOY_HOST` | VPS の Tailscale IP（`100.x.y.z`。管理画面の Machines で確認。Actions の実行環境では `….ts.net` の名前が引けず `Could not resolve hostname` になるため IP を使う） |
| `DEPLOY_SSH_KEY` | B の秘密鍵（`-----BEGIN OPENSSH PRIVATE KEY-----` から末尾まで） |
| `DEPLOY_KNOWN_HOSTS` | B の `ssh-keyscan` の出力 1 行（先頭が `DEPLOY_HOST` と同じ IP であること） |

#### 反映のしかた

**起動する前に、実行中・待機中の Deploy (production) がないか確かめる。** `concurrency`（`production-deploy`）は同時に 1 本しか走らせないが、待機できるのも 1 本だけで、待機中のものがあるときに次を起動すると、待機中だった方は取り消される。重ねて起動しない。

```bash
R=ligarejapan-hue/property-management
# 1. 終わっていない Deploy (production) を探す（何も出なければ 3 へ）
gh run list -R $R --workflow deploy.yml --limit 20 \
  --json databaseId,status,headSha,createdAt \
  --jq '.[] | select(.status != "completed") | "\(.databaseId) \(.status) \(.headSha[0:8]) \(.createdAt)"'
# 2. 出たら、1 本ずつ完了まで待つ（終了コードが 0 以外なら失敗。ログを見てから先へ進む）
gh run watch <databaseId> -R $R --exit-status
#    待ち終わったら 1 をもう一度流し、何も出なくなるまで繰り返す。
#    完了した回が反映した版（headSha）が、今回反映したい main の最新と同じなら、起動し直さなくてよい。
# 3. 起動する（1 回だけ。migration があるときは先に §6 の手順 3.5 のバックアップを取り、inputs[migrate]=true）
T=$(date -u +%Y-%m-%dT%H:%M:%SZ)   # 起動の直前の時刻を控える（4 で使う）
gh api repos/$R/actions/workflows/deploy.yml/dispatches \
  -X POST -f ref=main -f 'inputs[confirm]=deploy' -F 'inputs[migrate]=false'
# 4. いま起動した回（T より後に作られた回）が一覧に出るまで、この手順だけを繰り返す。見つかったら完了まで見る
until ID=$(gh run list -R $R --workflow deploy.yml --event workflow_dispatch --limit 5 \
    --json databaseId,createdAt --jq "[.[] | select(.createdAt >= \"$T\")] | last | .databaseId // empty") && [ -n "$ID" ]; do
  sleep 10
done
gh run watch "$ID" -R $R --exit-status
```

- 1 で別の人・別のセッションの実行が見つかったときは、取り消さずに完了を待つ（途中で止めると build や再起動の途中で終わることがある）。
- 3 の起動が成功したら（`gh api` がエラーを返さなければ）、**起動し直さない**。新しい回が一覧に出るまで数秒〜数十秒かかることがあるので、4 の繰り返しで待つ（1 や 3 に戻ると、同じ反映をもう一度起動してしまう）。3 が失敗したときだけ、原因を見てから 1 からやり直す。

- 画面から: Actions → **Deploy (production)** → Run workflow（branch は `main`）→ confirm に `deploy`、migration があるときだけ `migrate` にチェック（先に §6 の手順 3.5 でバックアップを取る）→ Run。
- 起動後は実行結果（各工程の OK/NG・反映前後の版・HTTP 応答）を確かめる。
- Claude Code はこの経路を起動しない（反映は §6.1a）。

#### スクリプトを変えたとき

`deploy/vps/pm-deploy.sh`・`deploy/vps/pm-deploy-ssh.sh` を変えた PR を反映したら、B の `install` 2 行を流し直して `/usr/local/sbin/` を置き直す（置き直すまでは古いスクリプトで動く）。`deploy/vps/pm-deploy-local.sh`（§6.1a）は反映のたびに手元から送るので、置き直しは要らない。

⚠ 版ごとの置き場（§6.1b）に移ったあとは、`/opt/property-management` は矢印なので、B の `install` の元は `/opt/property-management/deploy/vps/…`（＝今の置き場の中）のままでよい。**置き直す前の古い pm-deploy は、矢印の先（今動いている置き場）でその場の build をする**（動きはするが、反映中に画面が落ちうる前の作りのまま）。置き場を分ける PR を反映したら、すぐ置き直す。

### 6.1a 手元の反映スクリプト（`deploy/vps/pm-deploy-local.sh`）

Claude Code が本番反映に使う経路（2026-11-03 のユーザー指示・CLAUDE.md §13）。中身は §6 の手順と同じ（取得 → 依存の入れ直し → prisma generate →（migration があればバックアップ → migrate deploy）→ build → prune → 再起動 → smoke 8 本。DB まで届くかを見る `/api/health` が 200 であることも確かめる）。**2026-12-09 から、新しい版は別の置き場で作ってから切り替える**（§6.1b）。

**決まり**

- ユーザーが「反映して」と指示したときだけ使う。反映するのは、その指示を受けた 1 つのセッションだけ（ほかのセッションは反映しない）。
- 反映前に、PR が merge 済みで main の CI が green であることを確かめる。範囲（`git log <本番の版>..origin/main`）に、ほかのセッションの変更が入っていれば報告に書く。
- 反映（反映前の点検・反映・反映後の確認）以外の目的で VPS に SSH しない。app.env・timer・nginx などの変更はユーザー作業。
- **鍵は §6.1 と同じ `/run/pm-deploy.lock`。** 鍵を取るまでは本番を何も変えない。もう一方（Actions の反映・別の手元の反映）が動いていれば、最大 `LOCK_WAIT` 秒（既定 1800）待ち（ログに `WAITING_LOCK` → `LOCK_ACQUIRED`）、待ちきれなければ何も変えずに `LOCKED` で終わる。待っている間に相手が同じ版まで進めていても、念のため作り直す（`SAME_VERSION_AFTER_WAIT`。相手が build や再起動の途中で失敗していても直るように）。移行の間は、古い写しが使っていた `/root/pm-deploy.lock` も続けて取る。
- **migration があるときは、`prisma migrate deploy` の前にスクリプトが DB のバックアップを取る**（§6 の手順 3.5 と同じ。「この回の差分に migration がある」か「DB に未適用の migration がある（`prisma migrate status` が 0 以外。状態を確かめられないときも含む）」のどちらかで取るので、版だけ先に進んで途中で落ちたあとの再実行でも抜けない。`/var/backups/property-management/pre-migration/db-<旧版>-<日時>.dump`・読めるかを `pg_restore --list` で確かめる）。取れない・読めないときはそこで止まり、migrate・build・再起動へ進まない。控えは smoke まで通ったあとで 3 世代だけ残す。

**使い方（手元の Git Bash から・main を最新にした本体の checkout で）**

```bash
cd /c/Users/issin/Desktop/Claude/property-management && git pull --ff-only -q origin main
SHA=$(git rev-parse --short=8 origin/main)
scp deploy/vps/pm-deploy-local.sh root@133.117.72.225:/root/pm-deploy.sh
ssh root@133.117.72.225 "chmod 700 /root/pm-deploy.sh; nohup /root/pm-deploy.sh $SHA > /root/pm-deploy.log 2>&1 & echo started"
# 終わるまで待つ（ログの最後の行で判断する）
until ssh -o BatchMode=yes root@133.117.72.225 'grep -qE "DEPLOY_DONE|SWITCH_DONE|ROLLBACK_DONE|SMOKE_NG|FAILED_AT|LOCKED|UNEXPECTED_SHA|WORKTREE_DIRTY|BUILD_OK_NO_RESTART" /root/pm-deploy.log'; do sleep 30; done
ssh root@133.117.72.225 'tail -30 /root/pm-deploy.log'
```

- サーバー側で nohup で走らせる（build は数分かかり、手元の接続が切れても反映は続く）。
- 結果の行: `DEPLOY_DONE`=完了 / `FAILED_AT`（「切り替えの前」と出るもの）・`UNEXPECTED_SHA`・`LOCKED`・`WORKTREE_DIRTY`=切り替えの前に止まった（本番は旧版のまま・作りかけの置き場は消える＝ログに `REMOVED_UNUSED_RELEASE`）/ `SMOKE_NG`=切り替え・再起動後の確認が期待と違う（`/root/pm-deploy.sh rollback` を検討。古い置き場は片付けずに残る）。
- そのほかの使い方（同じ `/root/pm-deploy.sh` で。鍵・待ち方・結果の見方は同じ）:
  - `pm-deploy.sh <版> norestart` … 作るだけで切り替えない（`BUILD_OK_NO_RESTART release=<名前>`）。出すときは `pm-deploy.sh switch <名前>`（`SWITCH_DONE`）。
  - `pm-deploy.sh rollback` … ひとつ前の置き場へ戻して再起動する（`ROLLBACK_DONE`。DB は戻さない）。§8.0。

### 6.1b 版ごとの置き場（2026-12-09〜）

2026-12-09、動いているアプリと同じ置き場で `npm ci --include=dev`（部品の入れ替え）と build をしている間に、まだ読み込まれていなかった画面（取引の書類）が部品を見つけられず、約 2 分 500（本文なし）になった（journal: `Failed to load external module rimraf-…: Cannot find module`）。そのため、新しい版は別の置き場で作ってから切り替える。

```
/opt/pm-releases/<日時>-<版8桁>/   版ごとの置き場（git・node_modules・.next を全部持つ。www-data 所有）
/opt/property-management         今使う置き場を指す矢印（シンボリックリンク）。systemd・定期実行はここを指したまま
/opt/pm-legacy-<日時>/            置き場を分ける前の /opt/property-management（初回の切り替えで移したもの）
```

- 反映（2 つの経路とも）: 今の置き場で `git fetch` → 新しい置き場へ `git clone --no-checkout`（同じディスク＝ハードリンクで速い）→ 取得元を GitHub に → `origin/main` を展開 → `npm ci --include=dev` → prisma generate →（migration）→ build → prune → **矢印の付け替え**（別名の矢印を `mv -Tf` で重ねる＝矢印が無い瞬間を作らない）→ 再起動 → 確認。止まるのは再起動の数秒だけ。
- **置き場の名前は build の前に決め、あとから変えない**（build の結果が置き場の場所を覚えているため。置き場を移したり名前を変えたりしない）。
- migration は今までどおり build の前に流す（足すだけの運用なので、切り替え前の旧版はそのまま動く）。
- 再起動のあと、プロセスが新しい置き場で動いているか（`/proc/<PID>/cwd`）と、`.next` に書けるか（unit の `ReadWritePaths=/opt/property-management/.next` が矢印の先に効いているか。プロセスの名前空間に入って書いてみる）を確かめる。だめなら `SMOKE_NG`（手元）/ NG（Actions）。
- 片付け: 確認まで通ったら、新しい 3 つを残して古い置き場を消す（今の置き場は数に関係なく消さない）。`/opt/pm-legacy-*` は自動では消さない（不要になったらユーザー作業で消す）。置き場 1 つは約 2GB。
- **初回**: `/opt/property-management` がまだ本物のフォルダなら、新しい置き場を作り終えたあとで `/opt/pm-legacy-<日時>` へ移して矢印に替える（別の作業は要らない）。移してから再起動までの数秒は、旧プロセスが新しい置き場の部品を読みうる（1 回だけ）。
- 今までの `.next.bak-*`（`.next` の退避）は使わない（legacy の中に残るだけ）。戻すのは置き場ごと（§8.0）。

### 6.2 Node.js 本体のセキュリティ更新（VPS）

npm の依存とは別に、VPS に入っている Node.js 本体も更新が要る。反映（pm-deploy）では更新されない。

- 2026-10-21 の Node.js セキュリティリリース（Brotli の境界外書き込み CVE-2026-111497、TLS のホスト名確認の抜け CVE-2026-105483 / 106069 / 106072、`dns.resolve` の NUL 切り詰め CVE-2026-105482 ほか計10件）の修正版は **v24.22.1 / v22.23.4 / v26.12.1**。この系統（24.x）では **v24.22.1 以上**にする。
- 確認: `node --version`（`/usr/bin/node` か `which node` の先を見る）
- NodeSource（apt）で入れている場合:
  ```bash
  sudo apt-get update
  sudo apt-get install -y nodejs   # 24.x の最新パッチに上がる
  node --version                   # v24.22.1 以上になったか
  sudo systemctl restart property-management
  ```
  （nvm で入れている場合は `nvm install 24 && nvm alias default 24` のあと、systemd の ExecStart のパスを新しい版に直して `daemon-reload` → restart）
- 補助のタイマー（pm-push-notify / pm-trip-auto-end / pm-agent-registry）も同じ node を使うので、上の更新で一緒に新しくなる。
- 再起動後は `/api/health` が 200 を返すことを確かめる。

### リリース同梱の一回限り作業（one-shot）

#### 売却DM 外部AI方式リリース（PR-D2）: 型の凍結印の照合

送付実績のある型（variant）の文面を後から差し替えられないようにするため、`dm_variants.template_frozen_at`
に印を入れる。**この照合を流さないと**、既に確定/送付済みの宛先を持つ型でも、割当で宛先が別の型へ
移った後に「確定の証拠」が消え、文面を差し替えられてしまう（送付済み文面の出所が失われる）。

⚠**migration では埋めていない**。`migrate deploy → restart` の窓では凍結を知らない旧ルート
（型の設定 PATCH / DELETE）がまだ動いており、印を先に立てると**凍結済みの型を書き換え・削除**
できてしまい、照合では復元できない。**新コードが動き始めた後（再起動のステップの後）に1回**流す。

```bash
# root で app.env を source して DATABASE_URL を通し、www-data で実行（devDeps の tsx が要る＝prune 前）
npx tsx scripts/reconcile-sale-dm-template-freeze.ts           # dry-run（件数だけ）
npx tsx scripts/reconcile-sale-dm-template-freeze.ts --apply   # 実書込
```

冪等（印がまだ無い型だけを拾う）なので、何度流しても結果は変わらない。
⚠**このリリース自体に migration は無い**（列は PR-D1 で追加済み）。

⚠**実行の順番（重要・@codex #376）**: このスクリプトは `tsx`（devDependencies）で動く。
通常手順どおり先に `npm prune --omit=dev` してしまうと **`tsx` が消えて実行できない**。
このリリースでは、**依存の後片付け（prune）を最後へ回す**:

1. `npm ci --include=dev`
2. build
3. restart
4. 照合（下のコマンド）
5. 依存の後片付け（prune）

反響の照合（PR-B）と同じ並びで、実績のある手順。

その数分間は売却DMの操作をしないこと（旧ルートと新ルートが混ざる窓を作らない）。

#### 売却DM LP型の土台(2026-09): migration

`20260909000000_add_dm_lp_variants` は additive のみ(表 `dm_lp_variants` 新設・`dm_recipient_drafts.lp_variant_id` 追加・FK は SET NULL)。バックフィル無し。既存キャンペーンは LP型0件=従来どおり(割当・集計・QR転送の結果は変わらない)。rollback は列と表の DROP で戻せる(enum の追加なし)。

#### 売却DM LP型「写真と図」(2026-09): migration

`20260910100000_add_dm_lp_assets` は additive のみ(表 `dm_lp_assets` 新設=写真ライブラリ、`dm_lp_variant_media` 新設=LP型の枠)。バックフィル無し。FK は `dm_lp_variant_media.asset_id → dm_lp_assets.id` が `ON DELETE RESTRICT`(使用中の写真は消せない=アプリ側でも先に枠から外させる)、`dm_lp_variant_media.lp_variant_id → dm_lp_variants.id` が `ON DELETE CASCADE`(LP型を消せば枠も一緒に消える)。rollback は2表の DROP で戻せる(enum の追加なし)。

公開口 `/lp-assets/<publicId>` は認証なし(`src/proxy.ts` の `PUBLIC_PATHS` に追加済み)。`publicId` は32桁の乱数で、いずれかのLP型が参照している写真だけを返す(ライブラリに入れただけ・削除済みは404)。レート制限は300/分。`Cache-Control: immutable` で1年キャッシュするため、**削除しても配布済みのキャッシュ（閲覧者のブラウザやCDN）にはしばらく残る**運用上の注意がある(差し替えは新しい `publicId` で行う設計)。⚠**nginx のアクセスログ除外は `/lp-assets/` にも必須**(`publicId` 自体は乱数でPIIではなく、公開ページの `Referrer-Policy: strict-origin`(オリジンのみ・パスは送らない)により `/lp-assets/<publicId>` へのリクエストの `Referer` に `/t/<token>` が載ることは無いが、多層防御としてアクセスログ除外は維持する。詳細と設定箇所は下の「売却DM LP型「公開LP」」節を参照)。

`STORAGE_BACKEND=server` の環境では `lp-assets/` 配下にファイルが増える(uploads と同じストレージ層を共用)。写真は**端末側で例外なく canvas 再エンコード**して長辺1600pxのJPEGにしてから送る(`src/lib/lp-asset-prepare.ts`。JPEGを含め無変換で送る道は無い=向きを画素に焼き込むため)ので、この機能で新規に追加したサーバー側の依存パッケージは無い。

公開配信する画像なので、**付随情報(メタデータ)はサーバー側で許可リスト方式により全て除去する**(`src/lib/lp-asset-metadata-strip.ts`)。メタデータのセグメント/チャンクは許可リスト方式で全て除去する(JPEG は SOI/DQT/DHT/DAC/DRI/DNL/SOFn/SOS〜EOI のみ、PNG は IHDR/PLTE/IDAT/IEND と固定長の色情報チャンク(gAMA/cHRM/sRGB/pHYs)のみ、WebP は VP8/VP8L/VP8X/ALPH のみ・アニメーションは拒否)。残るのは画素データそのもの(IDAT/エントロピー符号/VP8 ビットストリーム)だけで、そこに任意のバイトを載せることは形式上防げない(画像として表示される内容と同じ)。したがって JPEG の APPn(JFIF APP0・Exif APP1・IPTC APP13 等)と COM、PNG の tEXt/zTXt/iTXt/tIME/eXIf/iCCP と未知チャンク、WebP の EXIF/XMP /ICCP と未知チャンクは全て落ちる(VP8X の ICC/EXIF/XMP フラグも消し、RIFF サイズを数え直す)。⚠**PNG の `sBIT`/`bKGD`/`hIST`/`tRNS` は残さない**(@codex P2): これらは colour type ごとに厳密な固定長を持つため範囲チェックだけでは余りバイトを隠せてしまう。direct API 経由の PNG は透過情報を失うが、UI 経路は必ず JPEG に再エンコードされる(透過を持たない)ため実害はない。⚠**残す器の中身も検査する**: 固定長の PNG チャンク(IHDR=13/gAMA=4/cHRM=32/sRGB=1/pHYs=9)と PLTE(3の倍数かつ 3〜768=1〜256エントリ・0は malformed・colour type 0/4 には現れてはならない)、JPEG の SOFn/DQT/DHT/DAC/DRI/DNL/SOS の内部構造をぴったり使い切るかまで確かめ、余りバイトが出るものは 422 にする(許可した器の余白に情報を隠されないため)。⚠**アニメーション WebP(ANIM/ANMF チャンク・VP8X の Anim フラグ)は受け付けない**(ANMF は入れ子のサブチャンクを持てるため抜け道になる。画面側は静止JPEGしか作らないので実害なし)。⚠この段で **Exif の向き(Orientation)も落ちる**(画面側が全ての画像を canvas で再エンコードし向きを画素に焼き込んでから送るため保持しない)。⚠**器の形だけでなく構造の完全性(実データの有無)も検査する**(@codex P2): PNG は IDAT(合計 payload 長 > 0)が最低1つ必須・colour type=3(インデックス)なら最初の IDAT より前の PLTE が必須・IHDR の値域(幅高さ>0/bit depth/colour type/compression/filter/interlace)を検査・**残す chunk 全ての CRC32 を検算**し合わなければ 422、JPEG は DQT 最低1つ・DHT/DAC 最低1つ・最初の SOS の前の SOFn(幅高さ>0)・SOS〜EOI の entropy-coded data が1byte以上を必須にし、WebP は VP8/VP8L のどちらか1つ(key-frame start code / signature byte 込み)を必須にする。構造が読み切れない画像は保存せず 422 にする(fail-closed)。

前回反映分の本文に上限超えの小見出しがあっても写真の保存はできる(照合は本文との一致で行う)。バックフィルは不要。

#### 売却DM LP型「公開LP」(2026-09): migration

`20260911100000_add_dm_phone_tap` は additive のみ(`dm_recipient_drafts` に `phone_tap_count`(既定0)・`phone_tap_first_at`(nullable)を追加)。バックフィル無し。rollback は2列の DROP で戻せる(enum の追加なし)。

`20260912100000_add_dm_lp_page_view` も additive のみ(`dm_recipient_drafts` に `lp_page_first_at`(nullable)・`lp_page_view_count`(既定0)を追加)。バックフィル無し。rollback は2列の DROP で戻せる(enum の追加なし)。

**⚠「閲覧」は2種類あり、表によって使い分ける(@codex R10)**: `lp_first_access_at` は**QRを読み取られた**時刻で、飛び先がアプリ内ページでも外部LPでも立つ(計数 `recordTrackingHit` はページを出すかどうかの判定より前に走るため)。`lp_page_first_at` は**アプリ内のご案内ページを実際に返せた**時刻で、公開スイッチ未投入・LP型に文章なし・読み出し失敗のときは立たない。**DM型ごとの表(文面の成績)は前者**、**LP型ごと/組み合わせの表(ページの成績)と電話タップ率の分母は後者**を使う。前者だけで LP型を比べると、全員が同じ外部LPへ飛んでいる期間の訪問が「LP型別のページ成績」として出てしまう。

**⚠LP型ごと/組み合わせの集計は公開スイッチと同じ `SALE_DM_LP_PUBLIC_ENABLED` で出し分ける**: 未投入のうちは集計API が `byLpVariant`/`byPair` を返さず(応答の `lpMetricsEnabled: false`)、画面も表を出さない(「次の段階から表示します」の注記のみ)。画面(ブラウザ側)は env を読めないため、判定はサーバーで行い応答の `lpMetricsEnabled` を画面が見る。`DM型ごと`の閲覧率と反響の表はスイッチに関係なく従来どおり出る。

`/t/<token>` は今回から HTML を返す**経路を持つ**ようになる(公開ロールアウトゲート `SALE_DM_LP_PUBLIC_ENABLED` が有効かつ宛先に付いたLP型に文章が保存されていればアプリ内のご案内ページ、それ以外(ゲート無効・LP型なし)は従来どおり302で外部LPへ転送。未知tokenは従来どおり302(有効なtokenはゲート有効時のみページが出るため応答は当然異なる。tokenは11桁の base64url・60/分の制限))。レスポンスヘッダは `Cache-Control: no-store`・`X-Robots-Tag: noindex`・CSP `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`(外部読み込みなし・インラインCSSとscript1本のみ。`connect-src 'self'` は電話タップの送信が自分自身宛のときだけ通るようにするもので、これが無いと送信ごと遮断される)。電話ボタンのタップは `POST /t/<token>/phone-tap` で受け(常に204を返す=宛先の存在有無を漏らさない・レート制限60/分)、送付済み(`sent`)の宛先のときだけ `phone_tap_count`/`phone_tap_first_at` を更新する(反響としては数えない=反響は引き続き手入力)。社内プレビュー(LP型編集画面のプレビュー)はこのゲートの対象外で常に見える。

公開経路の設定読み出しは新設の `loadSaleDmPublicPageConfig`(会社案内・電話番号・公開ゲートの有無など表示判定に要る列/envだけを読み、謄本取得等の課金用APIキー列には触れない)。**⚠nginx のアクセスログ除外は `/u/` だけでなく `/t/` と `/lp-assets/` にも必須**(@codex PR#434 P1是正: 以前の版はここで `/t/` をアクセスログ除外の対象外としていたが誤りだった)。`/t/<token>` は査定申込フォーム(`POST /t/<token>/inquiry`)を送信できる権限そのものであり、URL を読めた者はトークンを再生して申込を送信できてしまう(`/t/` のアクセスログ除外はこれだけで必須=リクエスト行そのものに token が載る)。公開ページの `Referrer-Policy` は `strict-origin`(Referer はオリジンのみ・パスは送らない)に変更済みで、同一オリジンの自動サブリクエスト(favicon・`/lp-assets/<publicId>` の画像読み込みなど)が `Referer` に `/t/<token>` を載せて運ぶことは無くなった(@codex R10 是正)。それでも **`/lp-assets/` のアクセスログ除外は多層防御として維持する**(`publicId` 自体はPIIではないが、nginx の版差やログ形式の変更・将来のブラウザ挙動の変化など単一の仕組みに守りを委ねない)。したがって **`/t/` を中継する nginx の server ブロック全て**(公開ホスト `app.ligarejapan.com` の vhost・`deploy/nginx/property-management.conf.example` を元にした既定の `property-management` server・今後 `/t/` を中継する他の vhost を含む)で、`location ^~ /t/` と `location ^~ /lp-assets/` の両方に `/u/` と同じ `access_log off;` と `error_log /dev/null crit;` を設定すること(`deploy/nginx/property-management.conf.example` は反映済み・本番の `/etc/nginx/sites-available/app.ligarejapan.com` にも同じ location を足すこと)。

**広告用の公開ページ(`/lp/<公開名>`・設計 `docs/superpowers/specs/2026-10-20-lp-public-page-design.md`)**: DMの種類ごとに管理者が付けた公開名で開く、宛先を持たないご案内ページ(`GET /lp/<公開名>`)と、その申込の受け口(`POST /lp/<公開名>/inquiry`)。`src/proxy.ts` の `PUBLIC_PATHS` に `"/lp/"` を追加済み。**公開ホストの nginx(`/etc/nginx/sites-available/app.ligarejapan.com`)に `location ^~ /lp/` を足すこと**(`deploy/nginx/property-management.conf.example` の同名ブロックをそのまま写す。URL に資格情報は載らないが、query の `utm_*`/`gclid` は訪問者が自由に書ける文字列で既定のログ形式は query まで記録するため、`/t/` と同じく `access_log off;` と `error_log /dev/null crit;` を付ける=@codex #535 P2)。反映は `nginx -t` → `systemctl reload nginx` → `curl -s -o /dev/null -w '%{http_code}' https://app.ligarejapan.com/lp/<公開名>` が 200(公開名未設定なら 404)で確認する。公開ゲートは `/t/` と同じ `SALE_DM_LP_PUBLIC_ENABLED`。Google のタグ(gtag.js)はこのページだけ、LPの設定の「Googleタグ ID」が入っているときだけ読み込む(CSP の `script-src`/`connect-src`/`img-src`/`frame-src` を Google の配信元に限って広げる・DM 用の `/t/` は今までどおり外部読み込みなし)。

**HP の査定フォームの申込を受ける口(`POST /lp/hp-inquiry`・2026-12-23)**: HP(ligarejapan.com の WordPress・プラグイン `wordpress/ligare-satei-form-103` 1.0.8)が申込を保存したあと、HP のサーバーから署名つきの JSON を送る。社内システムは「査定の申込」に `source=hp` で記録する(同じ投稿IDは1件だけ)。**nginx・proxy.ts の変更は要らない**(公開ホストの `location ^~ /lp/` と `PUBLIC_PATHS` の `"/lp/"` のまま届く。公開名 `hp-inquiry` は使えないようにした)。
- 署名: `x-ligare-timestamp`(UNIX 秒)と `x-ligare-signature: v1=<HMAC-SHA256(鍵, "v1.<時刻>.<本文>") の16進>`。時刻が5分以上ずれていたら 401。鍵=app.env の `HP_INQUIRY_SECRET`(32字以上)と HP の wp-config.php の `define('LIGARE_PM_INQUIRY_SECRET', '<同じ値>');`。
- 応答は `{result}` だけ: 200 accepted / 200 duplicate(同じ申込の再送) / 401 rejected(署名・時刻) / 409 rejected(同じ番号で中身が違う) / 422 invalid(形が違う=HP は送り直さない) / 429 throttled / 503 unavailable(鍵なし)・busy(DB)。
- 監査: `hp_inquiry_submit`(result・HP の投稿ID・要確認か)と `hp_inquiry_rejected`(理由の列挙値・形の合う投稿IDだけ)。入力値・鍵・署名は書かない。
- **鍵の作り方**(長いランダムな文字列・16進の64字にする=記号を含まないので貼り間違いにくい): 手元の Windows なら PowerShell で `$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') })`、VPS・Mac なら `openssl rand -hex 32`。どちらも暗号用の乱数(`Get-Random` は使わない)。出た64字をそのまま使う。**値は画面の共有・チャット・メール・メモアプリに貼らない**(貼るのは HP の管理画面と app.env の2か所だけ)。HP の管理画面は空白なしの英数字・記号で32〜256字だけを受け付ける。
- 入れる手順(ユーザー作業・実装の反映のあと): ① 上のとおり鍵を1つ作る ② `/etc/property-management/app.env` に `HP_INQUIRY_SECRET=<値>` を追記(追記前に `app.env.bak-<日付>` を退避・600 のまま)して flock 付きで restart ③ HP のプラグインを 1.0.8 に入れ替える(WordPress の管理画面「プラグイン → 新規プラグインを追加 → プラグインのアップロード」で zip を選び「現在のものをアップロードしたもので置き換える」) ④ HP の管理画面「査定依頼 → 設定」の「社内システムの鍵」に同じ値を貼って「鍵を保存する」(保存したあとは画面に二度と出ない・「設定済み(日時)」とだけ出る)。wp-config.php に `define('LIGARE_PM_INQUIRY_SECRET', …)` が書いてあればそちらが優先され、管理画面の鍵は使われない(画面に「wp-config.php の鍵を使っています」と出る) ⑤ HP の査定フォームからテストの申込を1件送り、「査定の申込」に「HP 売却ページ」の札で出ること・HP の管理画面の「社内システム」列が「送信済み」になることを確かめる。
- 鍵の置き場所(1.0.8): 管理画面で入れた鍵は WordPress の DB(`wp_options` の `ligare_satei_pm_secret`・自動で読み込まない)に入る。画面・ログ・メールには出さないが、DB のバックアップと、DB を直接見られる人からは読める。気になるときは wp-config.php に書く方法(サーバーのファイルを直せる人の作業)へ移せる。
- **鍵の入れ替え(作り直し)**(漏れたかもしれないとき・担当者が替わったとき など): ① 新しい鍵を上の作り方で1つ作る ② app.env の `HP_INQUIRY_SECRET=` の行を新しい値に書き換え(書き換え前に `app.env.bak-<日付>` を退避・600 のまま)、flock 付きで restart ③ **続けてすぐ** HP の管理画面「査定依頼 → 設定 → 社内システムの鍵」の「新しい鍵(入れ替え)」に貼って「鍵を保存する」(前の鍵はその場で消える) ④ テストの申込を1件送り「送信済み」になるのを確かめる ⑤ 古い鍵を書いたもの(退避した app.env.bak など)は消す。②と③のあいだに届いた HP の申込は、鍵が合わず「送信待ち」になるが、HP が5分ごとに24時間送り直すので、③のあとに自動で届く(HP のメールと「査定依頼」への保存は、その間も今までどおり)。24時間を過ぎて「送れません(24時間送れなかった)」になったものは、HP の管理画面「査定依頼」の一覧で「社内システムへ送り直す」を押す。wp-config.php に鍵を書いている場合は、③の代わりに wp-config.php の値を書き換える。
- 鍵を止める: HP の管理画面の「管理画面で入れた鍵を消す」で、HP から社内システムへの送信が止まる(HP のメールと保存は今までどおり)。
- 確認: `curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{}' https://app.ligarejapan.com/lp/hp-inquiry` が鍵なしなら 503・鍵ありなら 401(署名なし)。

**検索に載せる公開LP(2026-12-07・`src/lib/sale-dm-letter/lp-search-index.ts`)**: 「DMの種類」の「検索に載せるときのリンクの名前」(`dm_scenarios.search_link_label`・2026-12-09)が入っている公開LPだけ(migration `20261209000000_dm_scenario_search_link_label` で、それまでの6つ=`ittou-apartment`・`ittou-mansion`・`kubun-mansion`・`ittou-apartment-compare`・`ittou-mansion-compare`・`kubun-mansion-compare` に同じ名前を入れた) `index,follow`・`<link rel="canonical">`(追跡用URL+`/lp/<公開名>`・広告の印なし)・ページ下の「ほかの物件のご相談」(公開中のほかの載せる LP へのリンク・名前=その欄・並び=DMの種類の並び順)を出す。ほかの公開LP・`/t/`・`/u/` は今までどおり `noindex,nofollow`。`/sitemap.xml`(名前の入った種類のうち公開の条件を満たすものだけ)と `/robots.txt`(何も禁止しない+Sitemap の行)はアプリが返す(`src/proxy.ts` の完全一致の公開パス)。**公開ホストの nginx(`/etc/nginx/sites-available/app.ligarejapan.com`)の 443 の server に `location = /robots.txt` と `location = /sitemap.xml` を足すこと**(`deploy/nginx/property-management.conf.example` の同名ブロックをそのまま写す。無いと「それ以外は 404」に当たる)。確認=`nginx -t` → `systemctl reload nginx` → `curl -s https://app.ligarejapan.com/robots.txt` と `curl -s https://app.ligarejapan.com/sitemap.xml` が中身を返す。社内用のホスト(tailnet)も同じ中身を返す(公開してよい URL だけ・検索の巡回は tailnet に届かない=出し分けない)。

反映後の確認: `grep -c " /t/" /var/log/nginx/<vhost名>.access.log` を reload の前後で実行し、reload 後にカウントが増え続けていないことを確認する(増え続けていれば location の適用漏れ)。⚠**既存ログの点検も必要**: 本番は2026-09-16に点検済みで、ローテーション済みの古いログに実在のトークンが1行だけ記録されていたが、その時点までそのトークン宛の手紙は未送付(`status` が `sent` でない)だったため申込は記録され得ない状態だった(実害なし)。新たに `/t/` を公開ホストへ足す環境では反映前に同様の点検を行うこと。

監査ログの action は2つ追加(社内プレビュー表示=`sale_dm_lp_preview_view`・電話タップ=`sale_dm_lp_phone_tap`)。公開LP表示は既存の `sale_dm_tracking_hit` をそのまま使う(この action は allowlist に載っていなかったので補完した=漏れの是正)。

**⚠公開ロールアウトゲート`SALE_DM_LP_PUBLIC_ENABLED`が無いと、本番反映と同時に既存の印刷済みQRがそのまま公開LPになる**: 公開LPのホストは `app.ligarejapan.com`(nginx の server ブロックで `/t/` `/u/` `/lp-assets/` だけを公開し、それ以外は 404。443 は公開アドレス限定で listen=tailscaled が 443 を保持しているため)で、このアプリに届く経路が既にあるため、このゲートが無ければ反映した瞬間に「送付済み・LP型に文章あり」の宛先へ以前印刷済みの `/t/<token>` が(HTTPS 切替前の平文HTTPのままでも)アプリ内ページとして出てしまう。そのためゲートの既定値は無効(未設定)で、下の切替手順の最後で明示的に有効化するまで `/t/` は従来どおり外部LPへ転送し続ける。

**所有者に実際に見せるための切替: 2026-09-16 切替完了(公開ホスト=`app.ligarejapan.com`)**。やり直し・拡張するときの記録(本番で確認済みの事実のみ):

1. DNS: `ligarejapan.com` のネームサーバーを Xserver(`ns1`〜`ns5.xserver.jp`)から お名前.com(`01`〜`04.dnsv.jp`)へ移した(ドメインは発注者のお名前.com アカウントで登録されており、Xserver の DNS は発注者が編集できないため)。移す前に既存レコードを全てお名前.com のゾーン取込で写し、Xserver の応答と照合済み(apex A `183.181.89.111`・ワイルドカード `*` A `183.181.89.111`・MX `0 ligarejapan.com`・SPF TXT・`lp` A と `www.lp` A `103.169.142.0`・`lp` TXT `canva-domain-verify`=Canva サイト)。会社サイト・メール・Canva は止まっていない。
2. 公開LPのホスト: お名前.com に A レコード `app` → `133.117.72.225` を追加。
3. 証明書: `certbot --nginx -d app.ligarejapan.com`(Let's Encrypt・自動更新。期限の通知は info@ligarejapan.com)。
4. nginx: `/etc/nginx/sites-available/app.ligarejapan.com`(有効化済み)。`/t/` `/u/` `/lp-assets/` だけを `proxy_set_header Host $host;` 付きで中継し、それ以外は 404(ログイン画面・社内API はこのホストに出さない)。**公開の口を新しく足したら、ここにも location を足す**。
5. 設定: `sale_dm_config.tracking_base_url` = `https://app.ligarejapan.com`、予備の `lp_url` = `https://ligarejapan.com/`(会社ホームページ=アプリ内LPの文章が無い手紙はここへ転送)。
6. `SALE_DM_LP_PUBLIC_ENABLED=1` を `/etc/property-management/app.env` に追加して restart 済み。
7. 切替前に印刷した手紙のQRは古いURLのまま(切替時点の送付済みは0通)。

⚠**nginx の 443 の罠**: certbot は `listen 443 ssl;`(全アドレス)を書くが、このサーバーでは tailscaled が tailnet 側アドレスで 443 を持っているため**黙って bind に失敗する**。`nginx -t` は通り reload も「成功」するのに、nginx は古い設定のまま動き続ける。エラーは `/var/log/nginx/error.log` の `bind() to 0.0.0.0:443 failed (98: Address already in use)` と `ss -tlnp | grep :443` でしか見えない。直し方=公開アドレスだけで listen する: `listen 133.117.72.225:443 ssl;` と `listen [2400:8500:2002:3371:133:117:72:225]:443 ssl;`。**今後ほかのホストで `certbot --nginx` を使うときも同じ修正が要る**。

⚠**`lp.ligarejapan.com` は Canva のサイト(公開中)=触らない**(A/TXT を変えない・このアプリへ向けない)。

外から確かめるとき、DNS のキャッシュが古い間は `curl --resolve app.ligarejapan.com:443:133.117.72.225 https://app.ligarejapan.com/...` を使う(手元のリゾルバが古いワイルドカード `183.181.89.111`=Xserver を返すことがあり、その 404・証明書エラーはアプリではない)。

#### 売却DM 公開LP「査定申込フォーム」(2026-09): migration

`20260916100000_add_dm_inquiries` は additive のみ(表 `dm_inquiries` 新設・`dm_recipient_drafts` に `form_inquiry_count`(既定0)・`form_inquiry_first_at`(nullable)を追加・`sale_dm_config` に `privacy_text`(nullable)を追加)。バックフィル無し。**`dm_inquiries.draft_id → dm_recipient_drafts.id` の外部キーは `ON DELETE RESTRICT`**(申込の個人情報を宛先の削除に巻き込んで消さない=申込がある宛先は削除できない)、`handled_by_id → users.id` は `SET NULL`。rollback は表の DROP と3列の DROP で戻せる(enum の追加なし)。⚠一度でも申込が入ったあとに rollback する場合は、`dm_inquiries` の行(氏名・電話などの個人情報)を先に退避するか消去の判断を取ってから DROP する。

**⚠公開の書き込み口(配信停止 `/u/`・電話タップ `/t/<token>/phone-tap`・査定申込 `/t/<token>/inquiry`)の送信元判定は Host ヘッダ基準**(`src/lib/public-origin.ts`)。nginx は `proxy_set_header Host $host;` を必ず渡す(外すとアプリが自分自身からの送信を「よそ」と判定して拒否する=配信停止ボタン・申込フォームが 403、電話タップが数えられない)。**あわせて公開ホストの vhost の `/t/` `/u/` `/lp-assets/` の location には `proxy_set_header X-Real-IP $remote_addr;` と `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` も必須**: 公開の口の端末IPごとの回数制限はこの2つをキーにする(`src/lib/public-rate-limit.ts` の `clientRateKey`)。無いと全訪問者が同じキー(`unknown`)を共有し、外部の1人が連投するだけで全員の申込フォームが回数制限にかかる。また X-Real-IP を nginx 側で上書きしないと、送信者がヘッダを偽って回数制限をすり抜けられる。(本番の `app.ligarejapan.com` の vhost は両方を設定済み=2026-09-16 確認。)`Origin: null`(Referrer-Policy が厳しいページからのフォーム送信で実ブラウザが付ける)と Origin なしは拒否しない。公開ページの `Referrer-Policy` は `strict-origin`。

申込は `status=sent` の宛先だけ記録する(送付前は 409「プレビュー中」)。レート制限は端末IP 10/分・token 5/時・全体 120/時。申込者への自動返信は無く、担当者へのメール通知は次段(`notify_status` 列は次段のために作成済み・今は `pending` のまま)。

#### 広告用の公開ページの営業よけ(2026-12-14): migration・env
`20261214000000_dm_inquiry_spam_review` は additive のみ(`dm_inquiries` に `spam_suspect`(既定 false)・`spam_reason`・`recaptcha_score`・`recaptcha_unverified`(どれも nullable)を追加)。既存行の埋め直しなし。戻すときはこの4列を DROP するだけ(古いコードは読まない)。

env: `RECAPTCHA_SITE_KEY` / `RECAPTCHA_SECRET_KEY` を `/etc/property-management/app.env` に入れて restart(ユーザー作業・値は HP の Contact Form 7 と同じキー)。**キーが無くても今までどおり動く**(お断り文だけ出る・申込は「reCAPTCHA未確認(キーが設定されていない)」の印つきで通常の扱い)。キーを入れるとページに Google の読み込みが入り、CSP に `https://www.google.com/recaptcha/`・`https://www.gstatic.com/recaptcha/` が足される。サーバーから `https://www.google.com/recaptcha/api/siteverify` へ送る(secret と券だけ・IP は送らない・5秒で打ち切り)。課金は設定しない方針(無料枠=組織全体で月1万件・HP と合算)。

#### 売却DM 申込の通知メール(2026-09): migration・新規依存

`20260918100000_add_mail_config_and_inquiry_notify` は additive のみ(表 `mail_config` 新設[singleton・1行のみ運用]・`users` に `inquiry_notify_enabled`(既定 false)・`inquiry_notify_email`(nullable)を追加・`dm_inquiries` に `notify_claimed_at`(nullable)を追加)。バックフィル無し。rollback は表の DROP と3列の DROP で戻せる(enum の追加なし)。

`20260919100000_add_inquiry_notify_sent_user_ids` も additive のみ(`dm_inquiries` に `notify_sent_user_ids`(`UUID[]` 既定 `'{}'`・NOT NULL)を追加)。レビュー指摘対応(P2): 送信に成功した宛先の user id をこの列へ逐次 push で追記し、手動の「再送」ボタン・サーバー再起動後の再開が同じ宛先へ二重送信しないための唯一の正本にする。バックフィル無し(既存行は空配列のまま=過去分は再送の対象になり得るが個人情報の重複送信ではなく実害はメール1通の再送のみ)。列は user id のみで個人情報を含まず、申込一覧の API/画面には出さない内部メタデータ。rollback は列の DROP で戻せる(enum の追加なし)。

新規の npm 依存 `nodemailer`(`@types/nodemailer` は devDependencies)。
> **注意(新規依存の到達性)**: 依存の取得コマンドが npm レジストリ(`registry.npmjs.org`)に到達できることが、このリリースの hard gate(他リリースの `cdn.sheetjs.com` 到達確認と同様に、反映前に到達を確認すること)。

送信設定(サーバー名・ポート・ユーザー名・パスワード・送信元・アプリのURL)は **DB(`mail_config`)へ保存する方式**で、env ではない。したがって新しい環境変数は無い。パスワードの暗号化には既存の `SALE_DM_SETTINGS_ENC_KEY`(売却DM設定と共用・本番に設定済み)を使うため、鍵の追加設定も不要。

反映後、次の手順で通知メールを有効化する(管理者の作業。**パスワードはこの手順の管理画面にだけ入力し、チャットや資料に書かない**):

1. 管理画面の「メール送信設定」(サイドバー「DM」グループ→`/admin/mail-settings`)を開き、Xserver のメールボックスの値を入力して保存する:
   - 送信サーバー: `sv****.xserver.jp`(Xserver サーバーパネルの「サーバー情報」で確認できる実際のホスト名)
   - ポート: `465`・接続方式: `SSL`
   - ユーザー名: メールボックスのメールアドレス全体(例 `info@ligarejapan.com`)
   - パスワード: そのメールボックスのパスワード(保存後は画面に戻らない=空欄のまま保存すると変更しない)
   - 送信元アドレス: 通知メールの From(通常はユーザー名と同じ)
   - アプリのURL: 通知メールのリンクに使う、社内から開ける https のアドレス(Tailscale の HTTPS アドレス)
   - 通知の詳しさ: 最小(既定)/詳しく
2. 「テスト送信」を押し、操作者自身の通知先にテストメールが届くことを確認する。届かない場合は画面に出るSMTPコード(許可リスト一致の短い符号)とヒントを見る(パスワードの値自体は成功時・失敗時ともに画面へ返らない)。
3. 利用者一覧の各行の「通知」ボタンから、査定申込の通知を受け取る人を個別にONにする(既定は全員OFF=このステップまでは誰にも届かない)。代替の通知先アドレスも設定できる(空欄なら本人のログインメールへ届く)。
4. Xserver のサーバーパネルで SPF と DKIM を有効化する(迷惑メールフォルダ対策。アプリ側の変更は不要)。
5. VPS から Xserver の SMTP ポートへ外向きに接続できることを確認する: `nc -vz sv****.xserver.jp 465`(ブロックされていると「テスト送信」が接続エラーで失敗する)。

通知の送信は申込の記録が終わった後にバックグラウンドで始まり、申込者への応答(フォーム送信の結果表示)を待たせない。送信は宛先ごとに最大4回(即時→30秒後→2分後→10分後)試みる。全員へ送り終えた申込は画面上とくに変化しない(「通知できていません」の帯が出ないことが成功の目印。「送付済み」のような固有の状態ラベルは画面には無い)。1人でも最終的に失敗した申込は「査定の申込」画面(`/properties/sale-dm/inquiries`)に「通知できていません」+「再送」ボタンとして残る(押すと同じ再試行を再度行う)。通知メールの内容・宛先は受信者ごとに変わる: 電話番号・メールアドレス・ご要望まで含む詳しい内容は、その受信者が画面でも所有者の電話・メールを平文で見られる権限を持つときだけ届き、それ以外の受信者には町名までの所在などの最小限だけが載る。**現場担当者(field_staff)は、自分が作成または担当している物件の申込についてのみ通知の対象になる。担当外の物件については、最小限の内容であっても通知が届かない(宛先の一覧に入らない)**。通知先が1人も設定されていない間は、申込のたびに失敗として記録され「査定の申込」画面に注意書きが出る(上記ステップ3で解消する)。

#### 反響の記録リリース（migration `add_dm_reaction_columns`）: 旧 sale_dm 送付記録の照合

この migration は既存の送付記録を全件「反応なし（no_response）」で初期化する。過去の売却DMで
返戻・LP反響が既に付いている宛先へ反響を反映するため、**このリリースの反映時に1回だけ**
照合スクリプトを実行する（冪等＝何度実行しても安全）。実行しないと、過去に返戻・返信のあった
宛先が反響なし扱いのまま DM 出力の除外対象にならない。

実行タイミング: **サービス再起動（ステップ7）で新コードが動き始めた後**。
旧プロセスが動いている間に照合を先に実行すると、照合〜再起動のあいだに旧コード
（送付記録への同期を持たない）が受けた LP アクセス・返戻の記録が draft にだけ残り、
送付記録側が「反応なし」のまま恒久的に取り残される（新コードなら以後のイベントが同期する）。

このリリースでは手順の順序を入れ替える: **ステップ5 build → ステップ7 再起動（新コードの
稼働確認）→ サービス一時停止 → スナップショット → 照合（dry-run→apply）→ サービス再開 →
ステップ6 `npm prune`**。`tsx` は devDependencies のため prune を照合の後に回す
（既に prune 済みなら `npm ci --include=dev` で入れ直してから実行し、
終わったら再度 `npm prune --omit=dev`）。

⚠**スナップショット〜apply の間はサービスを停止して書き込みを静止する**（quiesce）。稼働した
まま実行すると、スナップショットの後・apply の前に届いた正規の反響（LP アクセス・返戻・手動
編集）が、万一の巻き戻しで一緒に消えてしまう（下記ロールバックの `updated_at` ガードでも
この区間は守れない）。停止は数分・停止中は公開 LP 転送(`/t/`)も止まる点は許容する。

```bash
cd /opt/property-management
set -a && source /etc/property-management/app.env && set +a

# 0. 新プロセスの稼働を確認してから、照合ウィンドウの書き込みを静止する
sudo systemctl is-active property-management
sudo systemctl stop property-management

# 1. 実行前スナップショット（唯一の完全な巻き戻し手段・--apply 前に必ず取得）
sudo -u postgres pg_dump -Fc property_management > /root/pre-reconcile-$(date +%Y%m%d).dump

# 2. 事前確認（dry-run・書き込みなし・件数レポートのみ）
sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm \
  npx tsx scripts/reconcile-sale-dm-reactions.ts

# 3. 実書込
sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm \
  npx tsx scripts/reconcile-sale-dm-reactions.ts --apply

# 4. サービス再開
sudo systemctl start property-management
```

検証: `--apply` の件数レポート（対象／ブリッジ済み同期／新規対応付け／保守的付与／対応付けなし）が
dry-run と一致すること。反映後、物件詳細の「DM 送付履歴」で過去の売却DM行に反響
（連絡あり／宛先不明）が表示される。

ロールバック: 冪等＝**再実行が安全**という意味であり、**再実行は取り消しにはならない**
（一意一致で書いた `draft_id` は残り以後そのまま同期される／曖昧行への保守的付与は証拠が
消えても残る）。また「現在の列値を条件にした初期化 SQL」も安全な巻き戻しには**ならない**
（同期が手動反響を上書きした行は手動値が `manual_reaction_shadow` にしか残っておらず初期化で
消える／`cleared` 導出で `draft_id` だけ書かれた行は `reaction_source` が null のまま＝source では
拾えない）。**巻き戻しは実行前スナップショット（上記手順1で取得済み）からの復元のみを正とする**。

戻すとき（`property_dm_logs` の反響列＋`draft_id` だけを実行前の値に書き戻す。手動反響・
shadow 含め完全に戻る。全体復元より影響範囲が小さい）。⚠**巻き戻しは apply の検証で異常を
見つけた直後に行う**。スナップショット〜apply は上記のとおり書き込み停止中に行うため、この
区間に正規の更新は存在しない。サービス再開後に入った正規の反響更新（LP アクセス・返戻・手動
編集）を守るため、（1）**巻き戻し中もサービスを停止**して書き込みを静止し、（2）**apply 完了時刻
より後に更新された行はスキップ**する（`updated_at` ガード。その行は新しい正規の状態を保つ）:

```bash
# 巻き戻し中の書き込みを止める(quiesce)
sudo systemctl stop property-management

sudo -u postgres createdb pm_undo
sudo -u postgres pg_restore -d pm_undo /root/pre-reconcile-YYYYMMDD.dump
sudo -u postgres psql -d pm_undo -c "\copy (SELECT id, draft_id, reaction_status, reacted_at, reaction_note, reaction_source, manual_reaction_shadow FROM property_dm_logs WHERE method='sale_dm') TO '/tmp/pm-undo.csv' CSV"
# <APPLY_END_UTC> は --apply 完了時刻(UTC・例 2026-08-12 03:15:00)。これより後に
# 更新された行=apply 後の正規の反響更新が入った行は書き戻さない。
sudo -u postgres psql -d property_management <<'SQL'
CREATE TEMP TABLE undo_rows (id uuid, draft_id uuid, reaction_status text, reacted_at timestamp, reaction_note text, reaction_source text, manual_reaction_shadow jsonb);
\copy undo_rows FROM '/tmp/pm-undo.csv' CSV
UPDATE property_dm_logs t
SET draft_id = u.draft_id, reaction_status = u.reaction_status, reacted_at = u.reacted_at,
    reaction_note = u.reaction_note, reaction_source = u.reaction_source,
    manual_reaction_shadow = u.manual_reaction_shadow
FROM undo_rows u
WHERE t.id = u.id
  AND t.updated_at <= '<APPLY_END_UTC>'::timestamp;
SQL
sudo -u postgres dropdb pm_undo && sudo rm -f /tmp/pm-undo.csv

sudo systemctl start property-management
```

運用前提: 照合は**本番反映直後（手動の反響入力が始まる前）に1回だけ**実行し、dry-run と apply の
件数比較・履歴表示の確認までをその場で終える（巻き戻すなら即座に）。この時点で実行すれば、
上書きされ得る手動値がそもそも存在しない。コード自体を旧版に戻す場合は反響列は読まれなく
なるため、DB の巻き戻しは必須ではない。

#### 案件ステータスの整理(2026-10-20): migration 2本+restart の後に移し直し

migration `20261020120000_case_status_reorg_values`(enum の作り直し・`ChangeSource` に `auto`)と
`20261020120001_case_status_reorg_migrate`(やめた6値の物件を移す)は、通常手順の `migrate deploy` で流れる。

⚠**物件の表を書き直すので、その間(本番 約13万件・101MB で数秒の見込み。手元の 13.1万件で 1.3秒)は物件の読み書きが
待たされる**(@codex #538 R7)。利用の少ない時間に反映する。1つ目の migration は全体を1つのトランザクションにして、
表を押さえるまでの待ちを10秒まで(`lock_timeout`)にしてある。長い問い合わせのせいで10秒で押さえられなければ、
migration は失敗して**何も変わらない**(旧コードのまま動き続ける・build へ進まない)。そのときは失敗の記録を片付けて、
空いている時に流し直す(手元で「表を25秒押さえた状態→失敗・型は元のまま→片付けて流し直し→成功」を確認済み):

```bash
npx prisma migrate resolve --rolled-back 20261020120000_case_status_reorg_values
npx prisma migrate deploy
```

⚠ただし `migrate deploy` から restart までの間(build の数分)は**旧コードが動いていて、やめた値でも保存できる**。
その間に保存された物件は migration の移し替えを取りこぼす(@codex #538 R3 P2)。新コードはやめた値を受け付けない
ので、**restart の後に1回**、同じ移し替えを流す(冪等=該当が無ければ0件)。restart からこの SQL までの間に申込や
査定報告書が来ても、自動の切り替えはやめた値を移し先の値と同じに扱うので取りこぼさない(@codex #538 R6):

```sql
UPDATE properties SET case_status = 'contacting_owner', version = version + 1
  WHERE case_status IN ('owner_contacted', 'site_checked', 'confirming_owner', 'response_received', 'waiting_registry');
UPDATE properties SET case_status = 'new_case', version = version + 1
  WHERE case_status IN ('dm_target', 'dm_sent');
UPDATE properties SET case_status = 'closed', version = version + 1
  WHERE case_status IN ('done');
```

---

## 8. ロールバック手順

### 8.0 前の置き場へ戻す（§6.1b の作り・2026-12-09〜）

コードだけを直前の版へ戻すときは、置き場ごと戻す（build し直さない・数秒の再起動だけ）。

```bash
# 手元から（反映と同じ鍵を取る。もう一方の反映が動いていれば待つ）
scp deploy/vps/pm-deploy-local.sh root@133.117.72.225:/root/pm-deploy.sh
ssh root@133.117.72.225 "chmod 700 /root/pm-deploy.sh; nohup /root/pm-deploy.sh rollback > /root/pm-deploy.log 2>&1 & echo started"
# ログの最後が ROLLBACK_DONE なら戻った（smoke・置き場・.next に書けるかの確認つき）
```

- 「ひとつ前」＝今の置き場より名前（日時）が前のうち最後のもの。置き場が 1 つしか無ければ `/opt/pm-legacy-*`（置き場を分ける前の版）へ戻る。
- 戻した置き場は消さない（次の反映の片付けでも、今の置き場は残る）。もう一度新しい方へ進めるときは `pm-deploy.sh switch <名前>`、または普通に反映する。
- **DB は戻さない**。migration は足すだけの運用なので、古いコードはそのまま動く。消す・型を変える migration を入れた回や、下の 8.1 のような注意がある版より前へ戻すときは、下の手順の注意を先に読む。

以下は置き場を分ける前の手順（置き場に無い、もっと前の版へ戻すとき）。

```bash
cd /opt/property-management
set -a && source /etc/property-management/app.env && set +a

# 1. 旧バージョンに戻す
git checkout <previous-tag>
# build には devDependencies が必要（typescript / @types/* / vitest.config.ts の型解決）。
# ⚠ 直前で app.env を source 済み＝NODE_ENV=production のため、素の `npm ci` だと devDependencies が
#   省かれ build が失敗する。必ず `--include=dev` を付ける（build 成功後に `npm prune --omit=dev`）。
npm ci --include=dev
npx prisma generate

# 2. DB マイグレーションを巻き戻す（スキーマ変更があった場合のみ）
npx prisma migrate resolve --rolled-back <migration-name>

# 3. ビルド
npm run build

# 4. devDependencies を落として本番依存へ戻す
npm prune --omit=dev

# 5. サービス再起動
sudo systemctl restart property-management
sudo systemctl status property-management --no-pager
```

> スキーマ変更がない場合はステップ 2 不要。  
> migration がある反映では、§6 の手順 3.5 で直前にバックアップを取っておくこと。

### 8.1 広告用のご案内ページ(2026-10-20・migration `20261020090000_lp_public_page`)より前へ戻すとき

⚠この反映より前のコードは、申込(`dm_inquiries`)の宛先(`draft_id`)が必ずあるものとして読む(申込一覧の横断・通知メールの処理)。公開ページからの申込(`source='public'`・`draft_id IS NULL`)が1件でも入ったあとに旧コードへ戻すと、申込一覧が 500・その申込の通知の処理が落ちる(@codex #535 P1)。列を消す必要は無い(足した列はすべて任意)が、**旧コードを動かす前に公開ページからの申込の行を退避する**。順番が大事: **先にサービスを止めてから**退避する(動いたままだと、公開名を外す直前に受け付けた申込が退避のあとに入り得る=@codex #535 R3 P1)。

```bash
# 1. サービスを止める(受け口も止まる=この後は新しい申込が入らない)
sudo systemctl stop property-management
```

```sql
-- 2. (任意)公開名を外す(旧コードは public_slug を読まないので必須ではない。値は控えておき、再開時に付け直す)
SELECT id, name, public_slug FROM dm_scenarios WHERE public_slug IS NOT NULL;
UPDATE dm_scenarios SET public_slug = NULL WHERE public_slug IS NOT NULL;
-- 3. 公開ページからの申込を退避表へ(消さない・全列そのまま)
CREATE TABLE dm_inquiries_public_hold_<日付> AS SELECT * FROM dm_inquiries WHERE source = 'public';
DELETE FROM dm_inquiries WHERE source = 'public';
```

```bash
# 4. 旧コードへ(上の手順の 1・3・4・5)。⚠**手順 2 の `prisma migrate resolve --rolled-back` はこの migration には使わない**:
#    列は残したままなので「取り消し済み」と記録すると、次の `prisma migrate deploy` が同じ ADD COLUMN を
#    やり直して失敗する(@codex #535 R3 P1)。列を本当に消すときだけ、先に DDL を手で戻してから resolve する。
git checkout <previous-tag>
npm ci --include=dev
npx prisma generate
npm run build
npm prune --omit=dev
sudo systemctl start property-management
```

```sql
-- 5. 再び新コードへ進めたら戻す(id が同じなので二重にならない)。公開名も付け直す。
INSERT INTO dm_inquiries SELECT * FROM dm_inquiries_public_hold_<日付> ON CONFLICT (id) DO NOTHING;
```

退避した申込は旧コードの間は画面に出ない(対応中の案件があれば退避表を直接見る)。通知メール・受付メールは退避前に送信済みの分は再送されない(`notify_status`/`auto_reply_status` も退避表にそのまま残る)。

### 8.1a 案件ステータス「除外申請中」「除外」(2026-10-25・migration `20261025120000_case_status_lead_exclusion`)より前へ戻すとき

enum `CaseStatus` に `lead_exclusion_requested`(除外申請中)・`lead_excluded`(除外)を足しただけ(表は書き換えない)。値は残してよいが、**古い版はこの値を知らず、その行を読むと失敗し得る**。**サービスを止めてから**、その物件を版ごと控えて「コンタクト中」へ退避する(除外申請の欄 lead_exclusion_status はそのまま残る)。⚠`prisma migrate resolve --rolled-back` は使わない。

```bash
sudo systemctl stop property-management
```

```sql
CREATE TABLE case_status_lead_exclusion_backup_<日付> AS
  SELECT id, version, case_status::text AS case_status FROM properties
  WHERE case_status IN ('lead_exclusion_requested', 'lead_excluded');
UPDATE properties SET case_status = 'contact_attempting', version = version + 1
  WHERE case_status IN ('lead_exclusion_requested', 'lead_excluded');
```

再び新コードへ進めるときは、旧版を止めてから下を流し、そのあと start する(版がちょうど +1 の物件だけ戻す)。

```sql
UPDATE properties p SET case_status = b.case_status::"CaseStatus", version = p.version + 1
  FROM case_status_lead_exclusion_backup_<日付> b
  WHERE p.id = b.id AND p.version = b.version + 1 AND p.case_status = 'contact_attempting';
```

### 8.1b 案件ステータス「コンタクト中」(2026-10-22・migration `20261022120000_case_status_contact_attempting`)より前へ戻すとき

enum `CaseStatus` に `contact_attempting`(コンタクト中)を足しただけ(表は書き換えない)。値は残してよいが、**古い版はこの値を知らず、その行を読むと失敗し得る**(物件一覧・物件の画面)。**サービスを止めてから**、その物件を版ごと控えて「未着手」へ退避する。⚠`prisma migrate resolve --rolled-back` は使わない(値を残したままなので、記録が実態とずれる)。

```bash
sudo systemctl stop property-management
```

```sql
CREATE TABLE case_status_contact_backup_<日付> AS
  SELECT id, version FROM properties WHERE case_status = 'contact_attempting';
UPDATE properties SET case_status = 'new_case', version = version + 1 WHERE case_status = 'contact_attempting';
-- 変更履歴の値(old_value / new_value)は文字の列なので、古い版でも英字のまま出るだけ=直さない
```

旧コードへの切り替えは 8.1 の手順 4 と同じ。再び新コードへ進めるときは、旧版を止めてから下を流し、そのあと start する(版がちょうど +1 の=旧版の間に誰も保存していない物件だけ戻す)。

```sql
UPDATE properties p SET case_status = 'contact_attempting', version = p.version + 1
  FROM case_status_contact_backup_<日付> b WHERE p.id = b.id AND p.version = b.version + 1 AND p.case_status = 'new_case';
```

### 8.2 案件ステータスの整理(2026-10-20・migration `20261020120000_case_status_reorg_values` / `20261020120001_case_status_reorg_migrate`)より前へ戻すとき

enum `CaseStatus` に `contract_planned`(契約予定)・`contracted`(契約完了)、enum `ChangeSource` に `auto`(自動)を足し、やめた6値の物件を近い値へ移した。PostgreSQL は enum の値を消せないので値は残してよい。**古い版はこの3値を知らず、その行を読むと失敗し得る**(物件一覧・物件の変更履歴)ため、**サービスを止めてから**その行を古い版が知っている値へ退避する。やめた6値からの移し替えは戻さない(古い版も移し先の値を知っている)。

```bash
sudo systemctl stop property-management
```

```sql
-- 契約予定・契約完了の物件を、その時点の版(version)ごと控えて「商談中」へ(戻し先は控えから復元する)
CREATE TABLE case_status_reorg_backup_<日付> AS
  SELECT id, case_status::text AS case_status, version FROM properties WHERE case_status IN ('contract_planned', 'contracted');
UPDATE properties SET case_status = 'negotiating', version = version + 1
  WHERE case_status IN ('contract_planned', 'contracted');
-- 自動で書いた変更履歴を控えて「api」へ
CREATE TABLE change_logs_auto_backup_<日付> AS SELECT id FROM change_logs WHERE source = 'auto';
UPDATE change_logs SET source = 'api' WHERE source = 'auto';
```

旧コードへの切り替えは 8.1 の手順 4 と同じ(古いタグへ戻して入れ直し・build・start)。⚠`prisma migrate resolve --rolled-back` は使わない(値を残したままなので、記録が実態とずれる)。

再び新コードへ進めるときは、**旧版を止めてから**下の SQL を流し、そのあと新コードを start する(旧版は動いている間、やめた値でも保存できる=止めずに流すと取りこぼす)。

```bash
sudo systemctl stop property-management
# 新コードへ切り替えて入れ直し・build(migration は適用済みの記録があるので流れない)
```

```sql
-- 戻すのは「退避で版を1つ進めたあと、旧版の間に誰も保存していない行」
-- (版がちょうど +1)だけ=途中で別の段階に変えてから「商談中」に戻した物件なども上書きしない(@codex #538 P2)。
-- 版を進めずに書く経路は案件ステータスを書かない(版番号の走査の許可リスト)ので、版で見分けられる。
UPDATE properties p SET case_status = b.case_status::"CaseStatus", version = p.version + 1
  FROM case_status_reorg_backup_<日付> b WHERE p.id = b.id AND p.version = b.version + 1;
-- 戻せなかった行(SELECT b.*, p.case_status FROM case_status_reorg_backup_<日付> b JOIN properties p ON p.id = b.id
--   WHERE p.case_status::text <> b.case_status)は、旧版の間に保存された物件。画面で段階を確かめて必要なら手で直す。
UPDATE change_logs c SET source = 'auto' FROM change_logs_auto_backup_<日付> b WHERE c.id = b.id;
-- 旧版の間に、やめた値で保存された物件を移し直す(migration 20261020120001 と同じ対応表・@codex #538 R2 P2)。
-- migration は適用済みの記録があるので、もう一度は流れない=ここで手で流す。
UPDATE properties SET case_status = 'contacting_owner', version = version + 1
  WHERE case_status IN ('owner_contacted', 'site_checked', 'confirming_owner', 'response_received', 'waiting_registry');
UPDATE properties SET case_status = 'new_case', version = version + 1
  WHERE case_status IN ('dm_target', 'dm_sent');
UPDATE properties SET case_status = 'closed', version = version + 1
  WHERE case_status IN ('done');
```

```bash
sudo systemctl start property-management
```

### 現況「賃貸中」(`20261014090000_occupancy_rented`)より前へ戻すとき

この migration は enum `OccupancyStatus` に値 `rented`(賃貸中)を足すだけ。PostgreSQL は enum の値を消せないので、
値そのものは残してよい。ただし**古い版のアプリは `rented` を知らず、その行を読むと失敗し得る**ため、
旧版を起動する**前**に `rented` の行を古い版が知っている値へ戻す。

⚠**先にアプリを止めてから**変換する(@codex PR#512 2巡目)。動いている新しい版が変換の後に「賃貸中」を
保存すると、また `rented` の行ができて旧版が読めなくなる。順番:

1. `sudo systemctl stop property-management`(新しい版を止める=書き込みを止める)
2. 下の SQL を実行する
3. 上の手順 1・3・4(旧版へ戻してビルド)→ 手順 5 で起動(`restart` は停止中でも起動する)
   ⚠**手順 2(`prisma migrate resolve --rolled-back`)はこの migration では行わない**(@codex PR#512 4巡目)。
   `migrate resolve` は失敗した migration にしか使えず、成功済みのものには誤りを返して手順が止まる。
   enum の値も残すので、適用済みの記録はそのままでよい(再び新しい版へ進めても二重には当たらない)。

```sql
-- ① どの物件が賃貸中だったかを控える(再び新しい版へ進めたときに戻すため・@codex PR#512 5巡目)。
--    ⚠控えは消さずに**足していく**(やり直しても前回の控えが残る=10巡目・今の賃貸中も加わる=6巡目)。
--    psql は `-v ON_ERROR_STOP=1` で実行する(途中で失敗したら全体を取り消す)。
BEGIN;
CREATE TABLE IF NOT EXISTS occupancy_rented_backup (id uuid PRIMARY KEY, updated_at timestamp(3));
INSERT INTO occupancy_rented_backup (id, updated_at)
  SELECT id, updated_at FROM properties WHERE occupancy_status = 'rented'
  ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at;
-- ② 旧版の「入居中」(occupied)は賃貸中も含む意味だったので、occupied へ戻す。
-- ⚠版番号(version)も進める=開いたままの編集画面の古い保存を止める(@codex PR#512 45巡目)。
UPDATE properties SET occupancy_status = 'occupied', version = version + 1 WHERE occupancy_status = 'rented';
COMMIT;
```

再び新しい版へ進めるときは、**新しい版を起動する前**に控えから賃貸中に戻し、控えの表を消す
(起動してからだと、その間に人が直した現況を上書きしうる・6巡目)。順番: 旧版を止める →
新しい版をビルドし `prisma migrate deploy` → 下の SQL → 起動。

```sql
-- psql は `-v ON_ERROR_STOP=1` で。戻すのと控えから消すのは1つのトランザクション(片方だけ起きない・10巡目)。
-- ⚠戻した行だけを控えから消す(旧版で保存されて戻さなかった行は控えに残す=人が確かめる・13巡目)。
BEGIN;
WITH restored AS (
  UPDATE properties p SET occupancy_status = 'rented', version = p.version + 1
    FROM occupancy_rented_backup b
    WHERE p.id = b.id AND p.occupancy_status = 'occupied' AND p.updated_at = b.updated_at
    RETURNING p.id
)
DELETE FROM occupancy_rented_backup WHERE id IN (SELECT id FROM restored);
COMMIT;
-- 残った行(SELECT id FROM occupancy_rented_backup)は、旧版の間に保存された物件。
-- 画面で現況を確かめて必要なら賃貸中に直し、終わったら DROP TABLE occupancy_rented_backup;
```

(旧版で動いていた間に**一度でも保存された物件**は、`updated_at` が控えと違うので戻さない=人が直した現況を
上書きしない・@codex PR#512 8巡目。SQL の UPDATE は `updated_at` を動かさないので、控えの変換自体では変わらない。)

---

## 9. デプロイ資材テンプレート

リポジトリの `deploy/` にサーバー設定テンプレートを用意している。

| ファイル | 用途 |
|---------|------|
| `deploy/systemd/property-management.service.example` | systemd ユニットファイル雛形 |
| `deploy/nginx/property-management.conf.example` | nginx リバースプロキシ設定雛形 |
| `deploy/env/app.env.example` | 本番 `app.env` 雛形（シークレットなし） |

### systemd

```bash
sudo cp deploy/systemd/property-management.service.example \
         /etc/systemd/system/property-management.service
# ExecStart の node パスを `which node` の結果に書き換える
sudo systemctl daemon-reload && sudo systemctl enable --now property-management
```

### nginx

```bash
sudo cp deploy/nginx/property-management.conf.example \
         /etc/nginx/sites-available/property-management
# <YOUR_DOMAIN> を実際のドメインに置き換える
sudo ln -s /etc/nginx/sites-available/property-management \
           /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

**⚠公開の location の Referrer-Policy(2026-11-06)**: server ブロックの `add_header Referrer-Policy "strict-origin-when-cross-origin" always;` は、自分の `add_header` を持たない location へ引き継がれ、アプリが付けた値の**あとに**足される。ブラウザは後ろの値を使うので、公開ページの意図(`/t/` `/u/` `/lp/` `/lp-assets/`=`strict-origin`・`/submit/`=`no-referrer`)が負ける。設定例の443側の公開の location には、それぞれ `add_header` を3行(X-Frame-Options・X-Content-Type-Options・Referrer-Policy)入れてある(location に1つでも書くと server の分は全部消えるため、防御ヘッダも並べる)。本番の公開ホスト(app.ligarejapan.com)は 2026-11-06 に外から見て Referrer-Policy が1行だけ(=vhost は足していない)なので、今は直す要は無い。vhost の server に `add_header Referrer-Policy` を足すときは、公開の location にも同じ3行を足すこと。確かめ方(反映のあと): `curl -sI https://<公開ホスト>/u/x | grep -i referrer-policy` が `strict-origin` の1行だけになること(2行出るなら引き継ぎが残っている)。

### app.env

```bash
sudo cp deploy/env/app.env.example /etc/property-management/app.env
sudo chmod 600 /etc/property-management/app.env
sudo chown root:root /etc/property-management/app.env
# プレースホルダーを実値に書き換える
sudo vim /etc/property-management/app.env
```

#### Google ドライブ連携(書類の自動整理 第2段・2026-10-24〜)

管理 › ドライブ連携の「Google に接続」を使うには、次の2つを app.env に置く(どちらも Cloud Console の **ウェブ アプリケーション型** の OAuth クライアント。既存の rclone 用=デスクトップ型は使えない)。

```
GOOGLE_DRIVE_CLIENT_ID=<xxxx.apps.googleusercontent.com>
GOOGLE_DRIVE_CLIENT_SECRET=<GOCSPX-...>
```

- Cloud Console 側: APIs & Services › 認証情報 › 「OAuth クライアント ID を作成」› 種類=ウェブ アプリケーション › **承認済みのリダイレクト URI** に `https://<アプリの入口>/api/drive/oauth/callback`(管理画面に表示される「戻り先」をそのまま)。Drive API が有効であること。同意画面のスコープに `https://www.googleapis.com/auth/drive` を足す(公開ステータスが「テスト中」だと refresh token が7日で切れる=「本番環境」に)。
- 戻り先の土台は `NEXTAUTH_URL`(別にしたいときだけ `DRIVE_OAUTH_BASE_URL`)。
- refresh token は DB(`drive_connection`)に `SALE_DM_SETTINGS_ENC_KEY` で暗号化して保存(メール設定のパスワードと同じ)。state の署名は `NEXTAUTH_SECRET`。
- app.env を足したら flock 付きで restart。接続そのものは発注者がブラウザで「Google に接続」を押す(値は私たちが扱わない)。

**見回り(第2段b・timer `pm-drive-sync` 5分ごと)** — **timer は最後に有効にし、戻すときは最初に止める**。

1. 上の2つと「Google に接続」・フォルダの紐づけが済んでいること。
2. app.env に合言葉を足して(`printf 'DRIVE_SYNC_SECRET=%s\n' "$(openssl rand -base64 32)" >> app.env`・値は画面に出さない)flock 付きで restart。
3. 手で1回: `sudo systemctl start pm-drive-sync.service && journalctl -u pm-drive-sync -n 20`(応答は件数だけ=`links=… imported=… copied=…`)。
4. 最後に timer: `deploy/systemd/pm-drive-sync.{service,timer}.example` を `/etc/systemd/system/` へ写し、`daemon-reload` → `enable --now pm-drive-sync.timer`。
5. 止める: `sudo systemctl disable --now pm-drive-sync.timer`(合言葉を消せば口も 503 で休眠)。

動き(1回の読み書きは全物件で20件・1件20MBまで・前回の続きの物件から):
- アプリ → ドライブ: 紐づけた物件の添付(謄本・反響資料・査定報告書・**本人確認書類は除く**・**持ち主が別のアカウントのフォルダには複製しない**・複製のあとで本人確認書類に直したものはアプリの写しをゴミ箱へ・ほかの物件に紐づけたフォルダの中は見ない)を段階のフォルダ(既存の「契約資料」などはそのまま使う・無ければ「③契約関係」のように作る)へ、そろえた名前で複製。種類を直して名前が変わったら、アプリが置いた写しだけ名前を合わせる。人が同じ中身を置いてあれば複製せずに結ぶ。
- ドライブ → アプリ: 紐づけたフォルダの中(3階層まで)の、アプリが置いた写しでない・台帳に無い・同じ中身が無いファイル。直下=書類の受け取り箱 / 段階のフォルダ=添付(種類の自動判別・当たらなければそのフォルダの段階) / 「本人確認」のフォルダ=本人確認書類として守る / 「写真」の JPEG・PNG・WebP=写真タブ(位置情報を消す)。Google ドキュメント形式・形式外・20MB 超は取り込まない(台帳に残す)。
- 削除・移動・名前の変更はどちら向きにも反映しない。結果は管理 › ドライブ連携の「最後の見回り」「直近の失敗」に出る。

---

### 画面を閉じていても届く通知（Web プッシュ・通知 段階4）

設計書 `docs/superpowers/specs/2026-09-27-notifications-design.md` §7.6。**timer は最後に有効にし、戻すときは最初に止める**。

反映の順番:

1. `app.env` に `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`（`npx web-push generate-vapid-keys` で作る・値は画面やログに出さない）と `NOTIFICATIONS_PUSH_RUN_SECRET`（`openssl rand -base64 32`）を追記する（追記前に `app.env.bak-<日付>` を退避・600 のまま）。まだ timer は置かない。
2. 通常の更新手順（§6 の差分適用・`prisma migrate deploy` を含む）で反映して再起動する。送信の基準のカーソルは **migration を流した時刻** で初期化される（それより前の査定申込・謄本ジョブは送らない）。migration の中身と止まるもの:
   - `20261003120000_add_next_action_time`（段階3・次回対応の時刻の欄）: **`next_actions` を押さえて**列を足し、既存の全行に `reminder_rev_at` を埋めてからトリガーを作る。⚠列の追加（`ALTER TABLE`）は最も強い押さえ（ACCESS EXCLUSIVE）を取り、COMMIT まで続くので、**その間は次回対応の読み取りも書き込みも待たされる**（ホームの一覧・次回対応タブ・お知らせの件数が数秒止まる）。押さえるのを10秒待っても取れなければ失敗して何も変わらない（やり直しの手順は migration の先頭のコメント）。本番の件数なら数秒の見込みだが、**反映前に件数を確かめ**（`SELECT count(*) FROM next_actions;`）、利用の少ない時間に流す。戻すときはアプリだけを前の版に戻し、列とトリガーは残す（前の版は列を知らないだけで動く）。
   - `20261004100500_add_registry_job_completed_index`: 謄本の一括取得の表に索引を足す（`CREATE INDEX CONCURRENTLY`＝書き込みを止めない）。失敗して INVALID の索引が残ったときのやり直しは migration の先頭のコメント。
   - `20261003130000_add_push_subscriptions` と `20261004100000_add_notification_deliveries`: 表の追加。新しい表から既存の表へ外部キーを張る瞬間だけ、`users`（と `push_subscriptions`）が**短く書き込み止め**になる（読み取りは止めない・行は書き換えない）。`20261004100000` は押さえるのを10秒待っても取れなければ失敗して何も変わらない（やり直しは `npx prisma migrate resolve --rolled-back 20261004100000_add_notification_deliveries` → `npx prisma migrate deploy`）。前の版のアプリとも両立する。
   - `20261004110000_add_edit_lock_loss_events`（段階4c）: 表の追加と、`notification_deliveries` の種類の CHECK の付け替え（行は変えない・`NOT VALID` で付けて COMMIT の後に読み書きを止めずに確かめる）。外部キーと CHECK の付け替えの一瞬だけ `users`・`notification_deliveries` が押さえられ、10秒待っても取れなければ失敗して何も変わらない（やり直しは `npx prisma migrate resolve --rolled-back 20261004110000_add_edit_lock_loss_events` → `npx prisma migrate deploy`）。⚠ただし最後の確かめ（`VALIDATE CONSTRAINT`・これも10秒まで待つ）**だけ**が失敗したときは、表と制約はもう入っているので `--rolled-back` は使わず、migration の末尾のコメントの2手順（確かめを流し直す → `migrate resolve --applied`）でやり直す。⚠この版から**編集の鍵の取り直し・管理者の解除がこの表に書く**ので、必ず migration を先に流してから再起動する（通常の手順どおり。逆にすると鍵の取得・解除が失敗する）。
3. 送信を手で1回だけ動かし、エラーなく終わることを確かめる:
   ```bash
   sudo cp deploy/systemd/pm-push-notify.service.example /etc/systemd/system/pm-push-notify.service
   sudo cp deploy/systemd/pm-push-notify.timer.example   /etc/systemd/system/pm-push-notify.timer
   sudo systemctl daemon-reload
   sudo systemctl start pm-push-notify.service
   journalctl -u pm-push-notify -n 20 --no-pager   # 件数の JSON が1行出れば成功（宛先・中身は出ない）
   ```
   鍵や合言葉が欠けている・表が無いときは送らずに失敗（503/500）で終わる。
4. timer を有効にする: `sudo systemctl enable --now pm-push-notify.timer`（確認: `systemctl list-timers pm-push-notify.timer`）。

元に戻す順番:

1. **timer を止める**: `sudo systemctl disable --now pm-push-notify.timer`（止めないまま戻すと定期実行が失敗し続ける）。
2. アプリを前の版に戻して再起動する。
3. 追加した表（`notification_deliveries`・`notification_delivery_refs`・`notification_fanout_queue`・`notification_source_events`・`notification_source_cursors`・`edit_lock_loss_events`）は前の版に影響しないので残す。消す場合はこの全部を消す（一部だけ残すと、反映し直したとき migration が「表がもうある」で失敗する。消す手順は各 migration の先頭のコメント。消したあとで反映し直すときは、消した migration ごとに `npx prisma migrate resolve --rolled-back <名前>` で適用済みの印を戻してから `migrate deploy`）。消すと送信の記録と基準のカーソルが失われ、再び反映したときはカーソルの初期化からやり直しになる。

⚠送信の口（`/api/notifications/push-run`）は合言葉で守っている。さらに nginx で外からは 404 にする（`deploy/nginx/property-management.conf.example` の `location = /api/notifications/push-run`。timer は `127.0.0.1:3000` を直接呼ぶので影響しない）。本番の nginx に足すときは `nginx -t` → `systemctl reload nginx`。

### 追客メールの送信(一括査定・査定申込のお客様・15分ごと)

設計: `docs/superpowers/specs/2026-11-16-inquiry-followup-mail-design.md`。お客様へ送るかどうかの本当のスイッチは画面(メール設定 → 追客メール)の ON/OFF で、最初は OFF。timer を置いても、OFF のあいだは何も送らない(進行中を止めるだけ)。

反映の順番(migration は無い。表は第1段の `20261117000000_lead_followup_mail` で入っている):

1. `app.env` に `LEAD_FOLLOWUP_RUN_SECRET`(`openssl rand -base64 32`・値は画面やログに出さない)を追記する(追記前に `app.env.bak-<日付>` を退避・600 のまま)。1回の上限を変えたいときだけ `LEAD_FOLLOWUP_MAX_SENDS_PER_RUN`(0〜200・既定20)。
2. 通常の更新手順で反映して再起動する。
3. nginx に `location = /api/lead-followup/run { return 404; }` を足す(`deploy/nginx/property-management.conf.example`)。`nginx -t` → `systemctl reload nginx`。timer は `127.0.0.1:3000` を直接呼ぶので影響しない。
4. 手で1回だけ動かし、エラーなく終わることを確かめる:
   ```bash
   sudo cp deploy/systemd/pm-lead-followup.service.example /etc/systemd/system/pm-lead-followup.service
   sudo cp deploy/systemd/pm-lead-followup.timer.example   /etc/systemd/system/pm-lead-followup.timer
   sudo systemctl daemon-reload
   sudo systemctl start pm-lead-followup.service
   journalctl -u pm-lead-followup -n 20 --no-pager   # 件数の JSON が1行出れば成功(OFF なら "enabled":false)
   ```
5. timer を有効にする: `sudo systemctl enable --now pm-lead-followup.timer`(確認: `systemctl list-timers pm-lead-followup.timer`)。
6. 送り始めるのは、画面で文面を入れて ON にしたとき。⚠ON にする前に、査定サイトの規約に「参加会社から連絡が来る」旨があるかを確かめる(設計 §0.4)。

1回の実行でやること: OFF なら進行中を止めて終わり → 送っている途中のまま30分を過ぎた行を止める → 足りない設定があれば何もしない → 一括査定の物件・受付メールが届いた査定申込を見つけて始める(ON にする前からいるお客様は、登録日・申込日から数えて次に日が来る通から) → 送る/飛ばす/保留へ移る/止める。送るのは日本時間 9:00〜20:00 の実行だけ・1回20通まで・同じアドレスへは20時間に1通まで。失敗した通は送り直さない(その追客は止まる)。

元に戻す順番:

1. **画面で追客メールを OFF にする**(進行中がすぐ止まる。ON に戻しても再開しない)。
2. **timer を止める**: `sudo systemctl disable --now pm-lead-followup.timer`。
3. 必要ならアプリを前の版に戻す。表はそのまま残してよい(前の版は送らないだけ)。

⚠応答・journal・監査ログには件数と定型コードだけが出る(宛先・件名・本文・SMTP の応答は出ない)。

## 10. 定期メンテナンス

| タスク | 頻度 | コマンド |
|--------|------|---------|
| DB バックアップ | 毎日 | `bash scripts/backup-db.sh` |
| 監査ログ確認 | 週次 | Admin → 監査ログ |
| 権限変更履歴確認 | 月次 | Admin → 権限変更履歴 |
| ストレージ使用量確認 | 月次 | ストレージサーバー管理画面 |
| パッケージ更新 | 月次 | `npm outdated` → `npm update` |

### バックアップ / リストア

```bash
# バックアップ実行（/var/backups/property-management/ に保存、30日保持）
bash scripts/backup-db.sh

# cron 設定（毎日 2:00）
echo "0 2 * * * www-data bash /opt/property-management/scripts/backup-db.sh \
  >> /var/log/pm-backup.log 2>&1" \
  | sudo tee /etc/cron.d/property-management-backup

# リストア（アプリ停止 → リストア → 再起動）
sudo systemctl stop property-management
bash scripts/restore-db.sh /var/backups/property-management/db_<TIMESTAMP>.sql.gz
sudo systemctl start property-management
```

## 11. マンション名簿の読み込み(2026-10-18〜)

セルフイン(一都三県)から集めたマンション一覧を、裏の名簿(`mansion_catalog`)に入れる。名簿は画面の「マンション棟」一覧には並ばない(物件登録の補完と、棟の検索の2段目だけ)。

1. 合言葉とフォルダを app.env に足す(root・値は画面に出さない・追記前に `app.env.bak-<日付>` に退避):
   `MANSION_CATALOG_LOAD_SECRET`(`openssl rand -base64 32`)・`MANSION_CATALOG_DIR=/var/lib/property-management/mansion-catalog` → `flock -n /root/pm-deploy.lock systemctl restart property-management`
2. 集めたファイルを写す(root。集める側のフォルダは DynamicUser の私有フォルダでアプリから読めない):
   `install -d -o www-data -m 750 /var/lib/property-management/mansion-catalog && install -o www-data -m 640 /var/lib/selfin-collect/buildings-*.jsonl /var/lib/property-management/mansion-catalog/`
3. 読み込む(合言葉は app.env から読む=画面に出さない):
   `set -a; . /etc/property-management/app.env; set +a; printf 'x-mansion-catalog-secret: %s\n' "$MANSION_CATALOG_LOAD_SECRET" | curl -s -X POST -H @- http://127.0.0.1:3000/api/mansion-catalog/load-run`
   → `{ files, inserted, updated, skipped, duplicates, linked }` の件数だけが返る(`linked`=今ある棟のうち名簿につないだ数)。
   ⚠8万8千件を一度に読む(1回 500 件ずつ)。数分かかる。同時に2回は動かない(409)。
4. 取り直したときは 2〜3 をもう一度(名簿だけが更新され、社内の棟の値は上書きしない)。
