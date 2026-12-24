/**
 * 個人ごとの API トークン(2026-12-25 発注者・iPhone のショートカットから間取り図を送る)。
 * 値の作り方・見出しの読み方(純関数)と、設定画面の API・トークンで入るときの確かめ。
 * DB は小さな作り物(行の配列)。値は乱数なので、テストでは毎回作る(本物の値は使わない)。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { writeAuditLog, session, store, users, attempts } = vi.hoisted(() => ({
  writeAuditLog: vi.fn(),
  attempts: { allow: true },
  session: { current: { id: "00000000-0000-4000-8000-000000000001", email: "a@example.com", name: "甲", role: "office_staff" } },
  store: { rows: [] as Record<string, unknown>[], seq: 0 },
  users: new Map<string, { id: string; email: string; name: string; role: string; isActive: boolean; passwordHash: string }>(),
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog }));
vi.mock("@/lib/self-password-attempts", () => ({ takeSelfPasswordAttempt: () => attempts.allow }));
vi.mock("@/lib/api-helpers", () => {
  class ApiError extends Error {
    status: number;
    code: string;
    constructor(status: number, message: string, code = "ERROR") {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiError,
    getApiSession: vi.fn(async () => session.current),
    apiResponse: (data: unknown, status = 200) => Response.json(data, { status }),
    parseJsonBody: async (req: Request) => {
      const t = await req.text();
      return t ? JSON.parse(t) : {};
    },
    handleApiError: (e: unknown) => {
      if (e instanceof ApiError) return Response.json({ error: { message: e.message, code: e.code } }, { status: e.status });
      if (e && typeof e === "object" && (e as { name?: string }).name === "ZodError") {
        return Response.json({ error: { code: "VALIDATION_ERROR" } }, { status: 422 });
      }
      return Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 });
    },
  };
});
vi.mock("@/lib/prisma", () => {
  type Row = Record<string, unknown>;
  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === "NOT") return !matches(row, v as Row);
      return row[k] === v;
    });
  const pick = (row: Row, select?: Row): Row => {
    if (!select) return { ...row };
    const out: Row = {};
    for (const [k, v] of Object.entries(select)) {
      if (k === "user") {
        const u = users.get(row.userId as string);
        out.user = u ? { id: u.id, email: u.email, name: u.name, role: u.role, isActive: u.isActive } : null;
      } else if (v) out[k] = row[k];
    }
    return out;
  };
  const apiToken = {
    findMany: vi.fn(async ({ where, select }: { where: Row; select: Row }) =>
      store.rows.filter((r) => matches(r, where)).map((r) => pick(r, select))),
    findFirst: vi.fn(async ({ where, select }: { where: Row; select: Row }) => {
      const r = store.rows.find((x) => matches(x, where));
      return r ? pick(r, select) : null;
    }),
    findUnique: vi.fn(async ({ where, select }: { where: Row; select: Row }) => {
      const r = store.rows.find((x) => matches(x, where));
      return r ? pick(r, select) : null;
    }),
    count: vi.fn(async ({ where }: { where: Row }) => store.rows.filter((r) => matches(r, where)).length),
    create: vi.fn(async ({ data, select }: { data: Row; select: Row }) => {
      store.seq += 1;
      const now = new Date();
      const row: Row = {
        id: `00000000-0000-4000-8000-${String(store.seq).padStart(12, "0")}`,
        lastUsedAt: null,
        revokedAt: null,
        createdAt: now,
        updatedAt: now,
        ...data,
      };
      store.rows.push(row);
      return pick(row, select);
    }),
    update: vi.fn(async ({ where, data, select }: { where: Row; data: Row; select?: Row }) => {
      const r = store.rows.find((x) => x.id === where.id);
      if (!r) throw new Error("no row");
      Object.assign(r, data, { updatedAt: new Date() });
      return pick(r, select);
    }),
  };
  // 利用者の行を押さえる(SELECT is_active, password_hash … FOR UPDATE)。値の並びの1つ目が利用者の id。
  const $queryRaw = vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    const u = users.get(values[0] as string);
    return u ? [{ is_active: u.isActive, password_hash: u.passwordHash }] : [];
  });
  const db: Record<string, unknown> = { apiToken, $queryRaw };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  return { default: db };
});

import { hashSync } from "bcryptjs";
import {
  apiTokenDisplayPrefix,
  generateApiToken,
  hashApiToken,
  isWellFormedApiToken,
  normalizeApiTokenName,
  parseBearerToken,
} from "../token";
import { MAX_ACTIVE_API_TOKENS_PER_USER } from "../limits";
import { resolveApiTokenSession } from "../server";
import { GET as listGET, POST as createPOST } from "@/app/api/me/api-tokens/route";
import { DELETE as revokeDELETE, PATCH as renamePATCH } from "@/app/api/me/api-tokens/[tokenId]/route";
import { POST as regeneratePOST } from "@/app/api/me/api-tokens/[tokenId]/regenerate/route";

const ME = session.current.id;
const OTHER = "00000000-0000-4000-8000-0000000000aa";
/** テスト用のパスワード(本物ではない)。 */
const PW = "test-pass-1234";
const PW_HASH = hashSync(PW, 10);

function jsonReq(method: string, body?: unknown): Request {
  return new Request("http://localhost/api/me/api-tokens", {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const ctx = (tokenId: string) => ({ params: Promise.resolve({ tokenId }) });
let ipSeq = 0;
/** 送り元を毎回変える(間違いの回数の制限を、テストどうしで持ち越さない)。 */
function bearerHeaders(value: string | null, ip = `10.0.0.${++ipSeq}`): Headers {
  const h = new Headers({ "x-real-ip": ip });
  if (value !== null) h.set("authorization", `Bearer ${value}`);
  return h;
}

beforeEach(() => {
  store.rows = [];
  store.seq = 0;
  users.clear();
  users.set(ME, { id: ME, email: "a@example.com", name: "甲", role: "office_staff", isActive: true, passwordHash: PW_HASH });
  users.set(OTHER, { id: OTHER, email: "b@example.com", name: "乙", role: "field_staff", isActive: true, passwordHash: PW_HASH });
  writeAuditLog.mockClear();
  attempts.allow = true;
});

describe("トークンの値(純関数)", () => {
  it("pmt_ と43文字の乱数。毎回違う", () => {
    const a = generateApiToken();
    const b = generateApiToken();
    expect(a).toMatch(/^pmt_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(isWellFormedApiToken(a)).toBe(true);
  });

  it("DB に置くのは SHA-256 の値で、元の値は入っていない", () => {
    const v = generateApiToken();
    const h = hashApiToken(v);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(v.slice(4, 20));
    expect(hashApiToken(v)).toBe(h);
  });

  it("一覧に出すのは頭の8文字だけ", () => {
    const v = generateApiToken();
    expect(apiTokenDisplayPrefix(v)).toBe(v.slice(0, 8));
    expect(apiTokenDisplayPrefix(v).startsWith("pmt_")).toBe(true);
  });

  it("Authorization: Bearer だけを読む。形の違う値は読まない", () => {
    const v = generateApiToken();
    expect(parseBearerToken(`Bearer ${v}`)).toBe(v);
    expect(parseBearerToken(`bearer ${v}`)).toBe(v);
    expect(parseBearerToken(`  Bearer   ${v}  `)).toBe(v);
    expect(parseBearerToken(v)).toBeNull();
    expect(parseBearerToken(`Basic ${v}`)).toBeNull();
    expect(parseBearerToken("Bearer pmt_short")).toBeNull();
    expect(parseBearerToken(`Bearer ${v}x`)).toBeNull();
    expect(parseBearerToken(null)).toBeNull();
    expect(parseBearerToken("")).toBeNull();
  });

  it("名前は前後の空白を落とし、空・41文字以上・制御文字は受けない", () => {
    expect(normalizeApiTokenName("  自分の iPhone ")).toBe("自分の iPhone");
    expect(normalizeApiTokenName("")).toBeNull();
    expect(normalizeApiTokenName("   ")).toBeNull();
    expect(normalizeApiTokenName("あ".repeat(40))).toBe("あ".repeat(40));
    expect(normalizeApiTokenName("あ".repeat(41))).toBeNull();
    expect(normalizeApiTokenName("a\nb")).toBeNull();
    expect(normalizeApiTokenName(12)).toBeNull();
  });
});

describe("設定画面の API(自分のトークン)", () => {
  it("発行すると値を1回だけ返し、DB には値そのものを置かない", async () => {
    const res = await createPOST(jsonReq("POST", { name: "自分の iPhone", currentPassword: PW }) as never);
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    const value: string = body.data.value;
    expect(isWellFormedApiToken(value)).toBe(true);
    expect(body.data.token.tokenPrefix).toBe(value.slice(0, 8));
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].tokenHash).toBe(hashApiToken(value));
    expect(JSON.stringify(store.rows[0])).not.toContain(value);
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "api_token_create", targetTable: "api_tokens" }));
    // 監査ログに値も頭の文字も載せない
    expect(JSON.stringify(writeAuditLog.mock.calls)).not.toContain(value.slice(0, 8));
  });

  it("一覧には値も SHA-256 の値も出さない", async () => {
    const created = await (await createPOST(jsonReq("POST", { name: "A", currentPassword: PW }) as never)).json();
    const res = await listGET();
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(created.data.value);
    expect(text).not.toContain(hashApiToken(created.data.value));
    expect(text).not.toContain("tokenHash");
    expect(JSON.parse(text).data[0]).toMatchObject({ name: "A", revokedAt: null, lastUsedAt: null });
  });

  it("一覧はほかの人のトークンを出さない", async () => {
    store.rows.push({ id: "00000000-0000-4000-8000-0000000000f1", userId: OTHER, name: "他人", tokenHash: "x", tokenPrefix: "pmt_zzzz", lastUsedAt: null, revokedAt: null, createdAt: new Date(), updatedAt: new Date() });
    const body = await (await listGET()).json();
    expect(body.data).toHaveLength(0);
  });

  it("名前が空・長すぎ・余計な項目は 422", async () => {
    expect((await createPOST(jsonReq("POST", { name: "", currentPassword: PW }) as never)).status).toBe(422);
    expect((await createPOST(jsonReq("POST", { name: "あ".repeat(41), currentPassword: PW }) as never)).status).toBe(422);
    expect((await createPOST(jsonReq("POST", { name: "A", userId: OTHER, currentPassword: PW }) as never)).status).toBe(422);
    expect(store.rows).toHaveLength(0);
  });

  it(`使えるトークンは ${MAX_ACTIVE_API_TOKENS_PER_USER} 個まで(無効にしたものは数えない)`, async () => {
    for (let i = 0; i < MAX_ACTIVE_API_TOKENS_PER_USER; i++) {
      expect((await createPOST(jsonReq("POST", { name: `T${i}`, currentPassword: PW }) as never)).status).toBe(201);
    }
    const over = await createPOST(jsonReq("POST", { name: "over", currentPassword: PW }) as never);
    expect(over.status).toBe(409);
    expect((await over.json()).error.code).toBe("API_TOKEN_LIMIT");
    await revokeDELETE(jsonReq("DELETE") as never, ctx(store.rows[0].id as string));
    expect((await createPOST(jsonReq("POST", { name: "again", currentPassword: PW }) as never)).status).toBe(201);
  });

  it("名前を直せる(値は変わらない)。ほかの人のトークンは 404", async () => {
    const created = await (await createPOST(jsonReq("POST", { name: "A", currentPassword: PW }) as never)).json();
    const id = created.data.token.id as string;
    const hashBefore = store.rows[0].tokenHash;
    const res = await renamePATCH(jsonReq("PATCH", { name: "B" }) as never, ctx(id));
    expect(res.status).toBe(200);
    expect((await res.json()).data.name).toBe("B");
    expect(store.rows[0].tokenHash).toBe(hashBefore);

    store.rows.push({ id: "00000000-0000-4000-8000-0000000000f2", userId: OTHER, name: "他人", tokenHash: "y", tokenPrefix: "pmt_yyyy", lastUsedAt: null, revokedAt: null, createdAt: new Date(), updatedAt: new Date() });
    expect((await renamePATCH(jsonReq("PATCH", { name: "乗っ取り" }) as never, ctx("00000000-0000-4000-8000-0000000000f2"))).status).toBe(404);
    expect((await revokeDELETE(jsonReq("DELETE") as never, ctx("00000000-0000-4000-8000-0000000000f2"))).status).toBe(404);
    expect((await regeneratePOST(jsonReq("POST", { currentPassword: PW }) as never, ctx("00000000-0000-4000-8000-0000000000f2"))).status).toBe(404);
    expect(store.rows[1]).toMatchObject({ name: "他人", tokenHash: "y", revokedAt: null });
    expect((await renamePATCH(jsonReq("PATCH", { name: "x" }) as never, ctx("not-a-uuid"))).status).toBe(404);
  });

  it("無効にすると、その値では入れない。2回押しても無効にした日時は変えない", async () => {
    const created = await (await createPOST(jsonReq("POST", { name: "A", currentPassword: PW }) as never)).json();
    const id = created.data.token.id as string;
    await expect(resolveApiTokenSession(bearerHeaders(created.data.value))).resolves.toMatchObject({ id: ME });
    const r1 = await (await revokeDELETE(jsonReq("DELETE") as never, ctx(id))).json();
    expect(r1.data.revokedAt).not.toBeNull();
    const r2 = await (await revokeDELETE(jsonReq("DELETE") as never, ctx(id))).json();
    expect(r2.data.revokedAt).toBe(r1.data.revokedAt);
    expect(writeAuditLog.mock.calls.filter((c) => c[0].action === "api_token_revoke")).toHaveLength(1);
    await expect(resolveApiTokenSession(bearerHeaders(created.data.value))).rejects.toMatchObject({ status: 401 });
  });

  it("作り直すと前の値は使えなくなり、新しい値で入れる。無効にしたものもまた使える", async () => {
    const created = await (await createPOST(jsonReq("POST", { name: "A", currentPassword: PW }) as never)).json();
    const id = created.data.token.id as string;
    await revokeDELETE(jsonReq("DELETE") as never, ctx(id));
    const res = await regeneratePOST(jsonReq("POST", { currentPassword: PW }) as never, ctx(id));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body.data.value).not.toBe(created.data.value);
    expect(body.data.token.revokedAt).toBeNull();
    await expect(resolveApiTokenSession(bearerHeaders(created.data.value))).rejects.toMatchObject({ status: 401 });
    await expect(resolveApiTokenSession(bearerHeaders(body.data.value))).resolves.toMatchObject({ id: ME });
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "api_token_regenerate", detail: { wasRevoked: true } }));
  });

  it("無効にしたものを作り直すときも上限を数える", async () => {
    for (let i = 0; i < MAX_ACTIVE_API_TOKENS_PER_USER; i++) await createPOST(jsonReq("POST", { name: `T${i}`, currentPassword: PW }) as never);
    const first = store.rows[0].id as string;
    await revokeDELETE(jsonReq("DELETE") as never, ctx(first));
    await createPOST(jsonReq("POST", { name: "fill", currentPassword: PW }) as never);
    const res = await regeneratePOST(jsonReq("POST", { currentPassword: PW }) as never, ctx(first));
    expect(res.status).toBe(409);
    expect(store.rows[0].revokedAt).not.toBeNull();
  });
});

describe("発行・作り直しは今のパスワードを確かめる(@codex #911 P2)", () => {
  it("パスワードが違う・空なら作らない(400)", async () => {
    const bad = await createPOST(jsonReq("POST", { name: "A", currentPassword: "wrong-pass" }) as never);
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe("INVALID_CURRENT_PASSWORD");
    expect((await createPOST(jsonReq("POST", { name: "A", currentPassword: "" }) as never)).status).toBe(400);
    expect((await createPOST(jsonReq("POST", { name: "A" }) as never)).status).toBe(422);
    expect(store.rows).toHaveLength(0);
  });

  it("⚠パスワードを変えたあとは、古いログイン(古いパスワード)のままでは作れない・作り直せない", async () => {
    const created = await (await createPOST(jsonReq("POST", { name: "A", currentPassword: PW }) as never)).json();
    const id = created.data.token.id as string;
    // 別の画面でパスワードが変わり(同じ取引でトークンも無効に)、そのあとで古いログインが押した
    users.get(ME)!.passwordHash = hashSync("new-pass-5678", 10);
    store.rows[0].revokedAt = new Date();
    expect((await createPOST(jsonReq("POST", { name: "B", currentPassword: PW }) as never)).status).toBe(400);
    expect((await regeneratePOST(jsonReq("POST", { currentPassword: PW }) as never, ctx(id))).status).toBe(400);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].revokedAt).not.toBeNull();
    await expect(resolveApiTokenSession(bearerHeaders(created.data.value))).rejects.toMatchObject({ status: 401 });
  });

  it("持ち主の行を押さえてから照合する(押さえる前に読んだパスワードで決めない)", async () => {
    const { default: db } = await import("@/lib/prisma");
    const q = (db as unknown as { $queryRaw: ReturnType<typeof vi.fn> }).$queryRaw;
    q.mockClear();
    await createPOST(jsonReq("POST", { name: "A", currentPassword: PW }) as never);
    const sql = (q.mock.calls[0][0] as TemplateStringsArray).join("?");
    expect(sql).toContain("FOR UPDATE");
    expect(sql).toContain("password_hash");
    expect(sql).toContain("is_active");
  });

  it("止められた人は作れない(401)", async () => {
    users.get(ME)!.isActive = false;
    expect((await createPOST(jsonReq("POST", { name: "A", currentPassword: PW }) as never)).status).toBe(401);
    expect(store.rows).toHaveLength(0);
  });

  it("試した回数が多いと 429(パスワードの変更と同じ数え)", async () => {
    attempts.allow = false;
    const res = await createPOST(jsonReq("POST", { name: "A", currentPassword: PW }) as never);
    expect(res.status).toBe(429);
    expect(store.rows).toHaveLength(0);
  });

  it("ほかの人のトークンを作り直そうとしても、パスワードを数える前に 404", async () => {
    attempts.allow = false;
    store.rows.push({ id: "00000000-0000-4000-8000-0000000000f3", userId: OTHER, name: "他人", tokenHash: "z", tokenPrefix: "pmt_zzzz", lastUsedAt: null, revokedAt: null, createdAt: new Date(), updatedAt: new Date() });
    expect((await regeneratePOST(jsonReq("POST", { currentPassword: PW }) as never, ctx("00000000-0000-4000-8000-0000000000f3"))).status).toBe(404);
  });
});

describe("トークンで入る(resolveApiTokenSession)", () => {
  async function issue(): Promise<string> {
    return (await (await createPOST(jsonReq("POST", { name: "A", currentPassword: PW }) as never)).json()).data.value;
  }

  it("正しいトークンなら持ち主として入る(持ち主の権限で動く)", async () => {
    const v = await issue();
    await expect(resolveApiTokenSession(bearerHeaders(v))).resolves.toEqual({ id: ME, email: "a@example.com", name: "甲", role: "office_staff" });
  });

  it("見出しが無い・違う値・形が違う値は 401(どれかは言わない)", async () => {
    await issue();
    const errs = await Promise.all([
      resolveApiTokenSession(bearerHeaders(null)).catch((e) => e),
      resolveApiTokenSession(bearerHeaders(generateApiToken())).catch((e) => e),
      resolveApiTokenSession(bearerHeaders("pmt_bad")).catch((e) => e),
    ]);
    for (const e of errs) {
      expect(e.status).toBe(401);
      expect(e.code).toBe("UNAUTHORIZED");
    }
    expect(new Set(errs.map((e) => e.message)).size).toBe(1);
  });

  it("持ち主が止められたら使えない", async () => {
    const v = await issue();
    users.get(ME)!.isActive = false;
    await expect(resolveApiTokenSession(bearerHeaders(v))).rejects.toMatchObject({ status: 401 });
  });

  it("間違いが続いた送り元は 429(正しいトークンでも10分待つ)・ほかの送り元は入れる", async () => {
    const v = await issue();
    const ip = "192.0.2.50";
    for (let i = 0; i < 10; i++) {
      await expect(resolveApiTokenSession(bearerHeaders(generateApiToken(), ip))).rejects.toMatchObject({ status: 401 });
    }
    await expect(resolveApiTokenSession(bearerHeaders(v, ip))).rejects.toMatchObject({ status: 429, code: "TOO_MANY_ATTEMPTS" });
    await expect(resolveApiTokenSession(bearerHeaders(v, ip), new Date(Date.now() + 11 * 60 * 1000))).resolves.toMatchObject({ id: ME });
    await expect(resolveApiTokenSession(bearerHeaders(v, "192.0.2.51"))).resolves.toMatchObject({ id: ME });
  });

  it("最後に使った日時は、1分より古いときだけ書き直す", async () => {
    const v = await issue();
    const t0 = new Date("2026-12-25T00:00:00Z");
    await resolveApiTokenSession(bearerHeaders(v), t0);
    expect(store.rows[0].lastUsedAt).toEqual(t0);
    await resolveApiTokenSession(bearerHeaders(v), new Date(t0.getTime() + 30_000));
    expect(store.rows[0].lastUsedAt).toEqual(t0);
    const t2 = new Date(t0.getTime() + 61_000);
    await resolveApiTokenSession(bearerHeaders(v), t2);
    expect(store.rows[0].lastUsedAt).toEqual(t2);
  });
});
