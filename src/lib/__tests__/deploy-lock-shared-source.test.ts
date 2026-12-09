// 本番反映の2つの経路(手元の反映スクリプト・GitHub Actions の pm-deploy)が同じ鍵で排他する配線の固定テスト。
//
// 背景(2026-11-02): 手元のスクリプトは /root/pm-deploy.lock、Actions 側は /run/pm-deploy.lock を使っていて、
// 2 つの経路が同時に走ると互いを止められなかった。2026-11-03 のユーザー指示で、手元のスクリプトの鍵を
// Actions 側と同じ /run/pm-deploy.lock にそろえ、もう一方が動いていれば待つ(待ちきれなければ何も変えずに止まる)。
// あわせて、migration がある回は反映前に DB のバックアップを取る(2026-11-01 のユーザー指示)ことも固定する。
import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8").replace(/\r\n/g, "\n");
}

const LOCK = "/run/pm-deploy.lock";
const local = readRepoFile("deploy/vps/pm-deploy-local.sh");
const actions = readRepoFile("deploy/vps/pm-deploy.sh");
const deployDoc = readRepoFile("docs/deploy.md");
const claudeMd = readRepoFile("CLAUDE.md");

describe("本番反映の鍵(2つの経路で共通)", () => {
  it("Actions 側(pm-deploy)は /run/pm-deploy.lock を flock する", () => {
    expect(actions).toContain(`exec 9>${LOCK}`);
    expect(actions).toMatch(/flock -n 9/);
  });

  it("手元の反映スクリプトも同じ /run/pm-deploy.lock を使う", () => {
    expect(local).toContain(`LOCK=${LOCK}`);
    expect(local).toContain('exec 9>"$LOCK"');
  });

  it("手元の反映スクリプトは、鍵が取れないとき待ち、待ちきれなければ LOCKED で止まる", () => {
    expect(local).toMatch(/flock -n 9 \|\|/);
    expect(local).toMatch(/flock -w "\$LOCK_WAIT" 9/);
    expect(local).toContain("LOCKED");
  });

  it("鍵を取る前に本番を変えない(fetch・置き場づくり・npm ci・切り替え・restart より前に鍵を取る)", () => {
    const lockAt = local.indexOf('exec 9>"$LOCK"');
    for (const op of ["fetch -q origin", "clone -q --no-checkout", "npm ci --include=dev", "mv -Tf", "mv -T ", "systemctl restart"]) {
      const at = local.indexOf(op);
      expect(at, op).toBeGreaterThan(lockAt);
    }
  });

  it("待っている間に別の経路が同じ版まで進めていても、途中で終わらずに作り直す(相手の失敗を残さない)", () => {
    expect(local).toContain("SAME_VERSION_AFTER_WAIT");
    expect(local).not.toMatch(/WAITED"? = 1[^\n]*exit 0/);
  });
});

// 鍵の部分を実際に動かして確かめる(flock がある環境=CI の Ubuntu だけ。Windows の Git Bash には無いので飛ばす)。
// スクリプトから「LOCK=… から「# ---- 鍵ここまで」の前まで」を抜き出し、鍵の場所だけ一時ファイルに差し替える。
const hasFlock = spawnSync("bash", ["-c", "command -v flock"], { encoding: "utf8" }).status === 0;
describe.skipIf(!hasFlock)("鍵の動き(実際に flock する)", () => {
  const start = local.indexOf(`LOCK=${LOCK}`);
  const end = local.indexOf("\n# ---- 鍵ここまで", start);
  const block = local.slice(start, end);

  it("抜き出した部分が鍵の処理そのもの(空振りしない)", () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(block).toContain('exec 9>"$LOCK"');
    expect(block).toContain('flock -w "$LOCK_WAIT" 9');
    expect(block).toContain("/root/pm-deploy.lock");
  });

  function run(holdSeconds: number, lockWait: number) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-lock-"));
    const newLock = path.join(dir, "new.lock");
    const oldLock = path.join(dir, "old.lock");
    const body = block.split(LOCK).join(newLock).split("/root/pm-deploy.lock").join(oldLock);
    const hold = holdSeconds > 0 ? `flock "${newLock}" sleep ${holdSeconds} & sleep 0.5\n` : "";
    const script = `set -euo pipefail\nLOCK_WAIT=${lockWait}\n${hold}${body}\necho GOT_LOCK\n`;
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8", timeout: 20_000 });
    fs.rmSync(dir, { recursive: true, force: true });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  }

  it("誰も持っていなければ、待たずに鍵を取る", () => {
    const r = run(0, 5);
    expect(r.status).toBe(0);
    expect(r.out).toContain("GOT_LOCK");
    expect(r.out).not.toContain("WAITING_LOCK");
  });

  it("もう一方が持っていれば待ち、空いたら鍵を取る", () => {
    const r = run(2, 10);
    expect(r.status).toBe(0);
    expect(r.out).toContain("WAITING_LOCK");
    expect(r.out).toContain("LOCK_ACQUIRED");
    expect(r.out).toContain("GOT_LOCK");
  });

  it("待ちきれなければ LOCKED で止まり、先へ進まない", () => {
    const r = run(4, 1);
    expect(r.status).toBe(1);
    expect(r.out).toContain("LOCKED");
    expect(r.out).not.toContain("GOT_LOCK");
  });
});

describe("migration がある回のバックアップ", () => {
  it("手元の反映スクリプトは prisma migrate deploy の前に pg_dump で控えを取り、読めるか確かめる", () => {
    const dumpAt = local.indexOf("pg_dump");
    const checkAt = local.indexOf("pg_restore --list");
    const migrateAt = local.indexOf("prisma migrate deploy");
    expect(dumpAt).toBeGreaterThan(-1);
    expect(checkAt).toBeGreaterThan(dumpAt);
    expect(migrateAt).toBeGreaterThan(checkAt);
  });

  it("控えを取るかは git の差分だけでなく、DB に未適用の migration があるか(prisma migrate status)でも決める(@codex #647 P1)", () => {
    // 版だけ先に進んで途中で落ちたあとの再実行では、git の差分が空でも migration は未適用のまま
    const statusAt = local.indexOf("prisma migrate status");
    expect(statusAt).toBeGreaterThan(-1);
    expect(statusAt).toBeLessThan(local.indexOf("pg_dump"));
    expect(local).toMatch(/if \[ -n "\$\(\$G diff --name-only "\$OLD" HEAD -- prisma\/migrations\)" \] \|\| ! \$WE \.\/node_modules\/\.bin\/prisma migrate status/);
  });
});

// 版ごとの置き場(2026-12-09): 動いているアプリの置き場で npm ci・build すると、その間に未読み込みの画面が
// 部品を読めず 500 になった(取引の書類・約2分)。新しい版は別の置き場で作り、矢印を付け替えてから再起動する。
// 実際の動き(初回の切り替え・rollback・switch・失敗時の後始末・片付け・Actions の経路)は Ubuntu の模型で確かめた(PR 本文)。
describe("版ごとの置き場(2つの経路で同じ作り)", () => {
  const routes = [
    { name: "手元", src: local, switchAt: (s: string) => s.lastIndexOf('switch_to "$NEWDIR"') },
    { name: "Actions", src: actions, switchAt: (s: string) => s.indexOf("mv -Tf") },
  ];
  for (const { name, src, switchAt } of routes) {
    it(`${name}: 置き場は /opt/pm-releases・矢印は /opt/property-management・3つ残す`, () => {
      expect(src).toContain("REL=/opt/pm-releases");
      expect(src).toMatch(/APP(_DIR)?=\/opt\/property-management/);
      expect(src).toContain("KEEP=3");
    });

    it(`${name}: 依存の入れ直しと build は新しい置き場で、切り替え(矢印の付け替え)と再起動はそのあと`, () => {
      const cdAt = src.indexOf('cd "$NEWDIR"');
      const ciAt = src.indexOf("npm ci --include=dev");
      const buildAt = src.indexOf("npm run build");
      expect(cdAt).toBeGreaterThan(-1);
      expect(ciAt).toBeGreaterThan(cdAt);
      expect(buildAt).toBeGreaterThan(ciAt);
      expect(switchAt(src)).toBeGreaterThan(buildAt);
      // 動いている置き場を進めない(以前の ff・その場の build はしない)
      expect(src).not.toContain("merge --ff-only");
    });

    it(`${name}: 矢印は別名で作って rename で重ねる(矢印が無い瞬間を作らない)・初回は本物のフォルダを legacy へ移す`, () => {
      expect(src).toMatch(/ln -sfn "\$(NEWDIR|target)" "\$APP(_DIR)?\.switching"/);
      expect(src).toMatch(/mv -Tf "\$APP(_DIR)?\.switching" "\$APP(_DIR)?"/);
      expect(src).toContain("/opt/pm-legacy-");
    });

    it(`${name}: 切り替えの前に止まったら作りかけの置き場だけ消す(releases の外・今の置き場は消さない)`, () => {
      expect(src).toContain('case "$NEWDIR" in "$REL"/?*)');
      expect(src).toContain("trap cleanup EXIT");
    });

    it(`${name}: 再起動後、プロセスが新しい置き場で動き .next に書けるか(ReadWritePaths が矢印の先に効くか)を確かめる`, () => {
      expect(src).toContain("/proc/$PID");
      expect(src).toContain("nsenter -t");
      expect(src).toContain(".pm-rw-probe");
    });
  }

  it("手元: 置き場の名前は build の前に決める(build の結果は場所を覚えている)・rollback と switch がある", () => {
    const nameAt = local.indexOf('NEWDIR="$REL/');
    expect(nameAt).toBeGreaterThan(-1);
    expect(nameAt).toBeLessThan(local.indexOf("npm run build"));
    expect(local).toMatch(/^\s+rollback\)/m);
    expect(local).toMatch(/^\s+switch\)/m);
    // 古い置き場の片付けは smoke まで通ったときだけ(SMOKE_NG では戻れるように残す)
    expect(local).toMatch(/if \[ "\$NG" = 0 \]; then\n\s+prune_releases/);
  });
});

describe("再起動後の確認", () => {
  it("DB まで届くかを見る /api/health が 200 であることも確かめる(Actions 側と同じ・@codex #647 P2)", () => {
    expect(local).toContain('"/api/health:200"');
  });
});

describe("決まりの文書", () => {
  it("CLAUDE.md §13 は、手元の反映スクリプトでの反映・1セッションだけ・反映以外の SSH をしないことを書く", () => {
    const s13 = claudeMd.slice(claudeMd.indexOf("## 13."), claudeMd.indexOf("## 14."));
    expect(s13).toContain("deploy/vps/pm-deploy-local.sh");
    expect(s13).toContain("1 つのセッションだけ");
    expect(s13).toContain(LOCK);
    expect(s13).not.toContain("Claude Code は VPS へ直接 SSH しない");
  });

  it("docs/deploy.md は手元の反映スクリプトの使い方と共通の鍵を書く", () => {
    expect(deployDoc).toContain("deploy/vps/pm-deploy-local.sh");
    expect(deployDoc).toContain(LOCK);
    expect(deployDoc).not.toContain("Claude Code は手元から VPS へ直接反映するスクリプト");
  });
});
