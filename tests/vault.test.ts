// Notte vault logins (lib/vault.ts), the settings API, and the placeholder path into the browser.
// The Notte vault API is faked in memory: no network, no key.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const vars = { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "vault-")), NOTTE_API_KEY: "test-notte-key", PHOTON_API_KEY: "photon-value-never-shown", PHOTON_SPACE_ID: "space_test", TRACEROOT_API_KEY: "" };
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  return { dir: vars.DATA_DIR, saved };
});

type Creds = { email?: string; username?: string; password: string; mfa_secret?: string };
const fake = vi.hoisted(() => ({
  vaults: new Map<string, Map<string, Creds>>(),
  created: 0,
  typed: [] as Array<{ selector?: string; value?: string }>,
}));
const root = (url: string) => new URL(url.includes("://") ? url : `https://${url}`).hostname.replace(/^www\./, "").split(".").slice(-2).join(".");

vi.mock("@/lib/notte", () => ({
  notte: () => ({
    Vault: (opts: { vault_id?: string; name?: string }) => {
      let id = opts.vault_id;
      const ensure = () => {
        if (!id) {
          id = `vault_${++fake.created}`;
          fake.vaults.set(id, new Map());
        }
        return fake.vaults.get(id)!;
      };
      return {
        get vaultId() {
          if (!id) throw new Error("not created");
          return id;
        },
        listCredentials: async () => [...ensure()].map(([url, c]) => ({ url, username: c.username ?? null, email: c.email ?? null })),
        hasCredential: async (url: string) => ensure().has(root(url)),
        getCredentials: async (url: string) => {
          const c = ensure().get(root(url));
          if (!c) throw new Error("404");
          return { ...c };
        },
        addCredentials: async (url: string, c: Creds) => void ensure().set(root(url), { ...c }),
        deleteCredentials: async (url: string) => void ensure().delete(root(url)),
      };
    },
    sessions: {
      execute: async (_id: string, a: { type: string; selector?: string; value?: string }) => {
        if (a.type === "fill") fake.typed.push({ selector: a.selector, value: a.value });
        return { success: true, message: "Filled." };
      },
    },
  }),
}));

const db = () => fs.readFileSync(path.join(env.dir, "db.json"), "utf8");

beforeEach(() => {
  fs.rmSync(path.join(env.dir, "db.json"), { force: true });
  fake.vaults.clear();
  fake.created = 0;
  fake.typed.length = 0;
});
afterAll(() => {
  for (const [k, v] of Object.entries(env.saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(env.dir, { recursive: true, force: true });
});

describe("vault logins", () => {
  it("creates one vault per user and keeps only labels in db.json", async () => {
    const { saveLogin, listLogins } = await import("@/lib/vault");
    await saveLogin({ url: "parabank.parasoft.com/parabank/index.htm", purpose: "bank", label: "ParaBank checking", username: "demo-user", password: "hunter2-secret", mfaSecret: "JBSWY3DPEHPK3PXP" });
    await saveLogin({ url: "https://mail.example.com", purpose: "email", email: "me@example.com", password: "mail-pass-secret" });
    expect(fake.created).toBe(1);
    const list = await listLogins();
    expect(list.map((l) => [l.domain, l.purpose, l.label ?? "", l.mfaSet])).toEqual([
      ["parasoft.com", "bank", "ParaBank checking", true],
      ["example.com", "email", "", false],
    ]);
    const all = db() + JSON.stringify(list);
    for (const secret of ["hunter2-secret", "mail-pass-secret", "JBSWY3DPEHPK3PXP"]) expect(all).not.toContain(secret);
  });

  it("replaces the username and keeps the stored password and 2FA when those are left blank", async () => {
    const { saveLogin } = await import("@/lib/vault");
    await saveLogin({ url: "https://bank.example.com", purpose: "bank", username: "old", password: "pw-1", mfaSecret: "JBSWY3DPEHPK3PXP" });
    await saveLogin({ url: "https://bank.example.com", purpose: "bank", username: "new", password: "", mfaSecret: "" });
    expect([...fake.vaults.values()][0].get("example.com")).toEqual({ username: "new", password: "pw-1", mfa_secret: "JBSWY3DPEHPK3PXP" });
  });

  it("refuses a new login without a password, and a one-time code as a 2FA seed", async () => {
    const { saveLogin } = await import("@/lib/vault");
    await expect(saveLogin({ url: "https://a.example.com", username: "u" })).rejects.toThrow(/password is required/);
    await expect(saveLogin({ url: "https://a.example.com", username: "u", password: "p", mfaSecret: "123456" })).rejects.toThrow(/base32/);
  });

  it("deletes a login from the vault and its label", async () => {
    const { saveLogin, deleteLogin, listLogins } = await import("@/lib/vault");
    await saveLogin({ url: "https://gym.example.org", purpose: "subscriptions", username: "u", password: "p" });
    await deleteLogin("https://gym.example.org");
    expect(await listLogins()).toEqual([]);
    expect(db()).not.toContain("example.org");
  });

  it("computes RFC 6238 codes", async () => {
    const { totp } = await import("@/lib/vault");
    // RFC 6238 test secret "12345678901234567890", T = 59 s -> 94287082 (8 digits).
    expect(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59_000, 8)).toBe("94287082");
  });
});

describe("placeholders into the browser", () => {
  it("gives the model placeholders, types the real value, and never logs it", async () => {
    const { saveLogin, preloadVaultSecrets, vaultLoginHint } = await import("@/lib/vault");
    const { buildTools } = await import("@/lib/agent/tools");
    const { update, read } = await import("@/lib/store");
    const { clearSecrets, resolveSecrets } = await import("@/lib/react-agent/secrets");
    await saveLogin({ url: "https://parabank.parasoft.com", purpose: "bank", username: "demo-user", password: "hunter2-secret", mfaSecret: "JBSWY3DPEHPK3PXP" });

    const p = await preloadVaultSecrets("run_v", "https://parabank.parasoft.com/parabank/index.htm");
    expect(p).toEqual({ username: "{{secret:vault.username}}", password: "{{secret:vault.password}}", mfa: "{{secret:vault.mfa}}" });
    expect(vaultLoginHint(p!)).not.toContain("hunter2");
    expect(resolveSecrets("run_v", "{{secret:vault.mfa}}")).toMatch(/^\d{6}$/);

    update((d) => void d.runs.push({ id: "run_v", userId: "me", choreId: "pay-electric-bill", status: "running", steps: [], startedAt: "" }));
    const tools = buildTools({ runId: "run_v", sessionId: "s", elements: new Map() });
    const out = await tools.fill.execute!({ target: "input[name=password]", value: "{{secret:vault.password}}" }, { toolCallId: "t", messages: [], context: {} } as never);
    expect(fake.typed.at(-1)).toEqual({ selector: "input[name=password]", value: "hunter2-secret" });
    expect(JSON.stringify(out) + JSON.stringify(read().runs)).not.toContain("hunter2-secret");

    clearSecrets("run_v");
    expect(() => resolveSecrets("run_v", "{{secret:vault.password}}")).toThrow(/not available/);
  });

  it("skips the vault entirely for a user without one", async () => {
    const { preloadVaultSecrets } = await import("@/lib/vault");
    expect(await preloadVaultSecrets("run_x", "https://parabank.parasoft.com")).toBeUndefined();
    expect(fake.created).toBe(0);
  });
});

describe("settings API", () => {
  it("lists logins and key status without any secret value", async () => {
    const { POST, GET, DELETE } = await import("@/app/api/vault/route");
    const add = await POST(new Request("http://x/api/vault", { method: "POST", body: JSON.stringify({ url: "https://bank.example.com", purpose: "bank", username: "u", password: "route-secret-pw" }) }));
    expect(add.status).toBe(200);
    const text = await (await GET(new Request("http://x/api/vault"))).text();
    expect(text).toContain('"domain":"example.com"');
    expect(text).toContain('"passwordSet":true');
    expect(text).not.toContain("route-secret-pw");
    expect(text).not.toContain("photon-value-never-shown");
    expect(JSON.parse(text).channels.find((c: { id: string }) => c.id === "photon").status).toBe("set");
    const del = await DELETE(new Request("http://x/api/vault?url=https%3A%2F%2Fbank.example.com", { method: "DELETE" }));
    expect(del.status).toBe(200);
  });

  it("explains a missing password instead of saving", async () => {
    const { POST } = await import("@/app/api/vault/route");
    const r = await POST(new Request("http://x/api/vault", { method: "POST", body: JSON.stringify({ url: "https://new.example.com", username: "u" }) }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/password is required/);
  });
});
