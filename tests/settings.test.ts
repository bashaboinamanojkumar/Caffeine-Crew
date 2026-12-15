// Settings drawer back end: server-key status, the secret proxy stub, the tab registry, and signing back in
// from the vault when a session expires. notte-sdk is faked in memory: no network, no key.
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeParaBank } from "./fixtures/fake-parabank";
import type { BrainContext, Decision } from "@/lib/react-agent/loop";

const env = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const vars = {
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "settings-")),
    NOTTE_API_KEY: "test-notte-key",
    PHOTON_API_KEY: "photon-value-never-shown",
    PHOTON_MOCK: "",
    PHOTON_SPACE_ID: "space_test",
    PRIMITIVE_API_KEY: "",
    PRIMITIVE_MOCK: "1",
    TRACEROOT_API_KEY: "",
    MAX_PER_PAYMENT_USD: "50",
  };
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  return { dir: vars.DATA_DIR, saved };
});

type Creds = { email?: string; username?: string; password: string; mfa_secret?: string };
const fake = vi.hoisted(() => ({ vaults: new Map<string, Map<string, Creds>>(), created: 0, starts: [] as Array<Record<string, unknown>> }));
const root = (url: string) => new URL(url.includes("://") ? url : `https://${url}`).hostname.replace(/^www\./, "").split(".").slice(-2).join(".");

vi.mock("notte-sdk", () => ({
  NotteClient: class {
    Vault(opts: { vault_id?: string }) {
      let id = opts.vault_id;
      const ensure = () => {
        if (!id) fake.vaults.set((id = `vault_${++fake.created}`), new Map());
        return fake.vaults.get(id)!;
      };
      return {
        get vaultId() {
          return id!;
        },
        listCredentials: async () => [...ensure()].map(([url, c]) => ({ url, username: c.username ?? null, email: c.email ?? null })),
        hasCredential: async (url: string) => ensure().has(root(url)),
        getCredentials: async (url: string) => ({ ...ensure().get(root(url))! }),
        addCredentials: async (url: string, c: Creds) => void ensure().set(root(url), { ...c }),
        deleteCredentials: async (url: string) => void ensure().delete(root(url)),
      };
    }
    sessions = {
      start: async (body: Record<string, unknown>) => (fake.starts.push(body), { session_id: "sess_1", viewer_url: "https://viewer.example/s" }),
      execute: async () => ({ success: true, message: "ok" }),
    };
  },
}));

const PROXY_VARS = ["NOTTE_SECRET_PROXY_HOSTS", "NOTTE_SECRET_PROXY_SERVER", "NOTTE_SECRET_PROXY_USERNAME", "NOTTE_SECRET_PROXY_PASSWORD", "NOTTE_SECRET_PROXY_CA"];
const CA = "-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----";

// No network, ever: Photon is "connected" here (key + space), so its texts would otherwise go out over the wire.
// Every outbound request is recorded and answered locally.
const sent: Array<{ url: string; body: string }> = [];
beforeEach(() => {
  fs.rmSync(path.join(env.dir, "db.json"), { force: true });
  fake.vaults.clear();
  fake.created = 0;
  fake.starts.length = 0;
  sent.length = 0;
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url instanceof Request ? url.url : url), body: String(init?.body ?? "") });
    return new Response(JSON.stringify({ id: "msg_fake" }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => {
  for (const k of PROXY_VARS) delete process.env[k];
  vi.unstubAllGlobals();
});
afterAll(() => {
  for (const [k, v] of Object.entries(env.saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(env.dir, { recursive: true, force: true });
});

describe("server keys in the drawer", () => {
  it("reports set / mock / missing without a value, and without touching the vault", async () => {
    const { GET } = await import("@/app/api/vault/route");
    const r = await GET(new Request("http://x/api/vault?keys=1"));
    const text = await r.text();
    expect(text).not.toContain("photon-value-never-shown");
    expect(text).not.toContain("test-notte-key");
    const keys = JSON.parse(text).channels as Array<{ id: string; tab: string; status: string; checks: { ok: boolean }[] }>;
    expect(keys.map((k) => k.id)).toEqual(["photon", "primitive", "llm", "notte", "secret-proxy", "traceroot"]);
    expect(keys.find((k) => k.id === "photon")).toMatchObject({ tab: "approvals", status: "set" });
    expect(keys.find((k) => k.id === "primitive")).toMatchObject({ tab: "approvals", status: "mock" });
    expect(keys.find((k) => k.id === "secret-proxy")).toMatchObject({ tab: "keys", status: "off" });
    for (const k of keys) for (const c of k.checks) expect(typeof c.ok).toBe("boolean");
    expect(fake.created).toBe(0);
  });
});

describe("secret proxy stub", () => {
  it("accepts exact hosts, *. wildcards and presets, and drops the rest", async () => {
    const { parseHosts } = await import("@/lib/secret-proxy");
    expect(parseHosts("Bank.example.com, *.example.com, @payments, *.com, https://x.com, x.com/path, x.com:443, bank.example.com")).toEqual({
      hosts: ["bank.example.com", "*.example.com", "@payments"],
      bad: ["*.com", "https://x.com", "x.com/path", "x.com:443"],
    });
    expect(parseHosts("a.com,*").hosts).toEqual(["*"]);
  });

  it("is off without hosts, uses the console's saved proxy without a server, and refuses unsafe settings", async () => {
    const { secretProxy, secretProxyStatus } = await import("@/lib/secret-proxy");
    expect(secretProxy({})).toBeUndefined();
    expect(secretProxy({ NOTTE_SECRET_PROXY_HOSTS: "@payments" })).toEqual({ type: "secret", hosts: ["@payments"] });
    expect(
      secretProxy({ NOTTE_SECRET_PROXY_HOSTS: "bank.example.com", NOTTE_SECRET_PROXY_SERVER: "https://proxy.example.com:443/", NOTTE_SECRET_PROXY_USERNAME: "u", NOTTE_SECRET_PROXY_PASSWORD: "proxy-pw", NOTTE_SECRET_PROXY_CA: CA.replace(/\n/g, "\\n") }),
    ).toEqual({ type: "secret", hosts: ["bank.example.com"], server: "https://proxy.example.com:443", username: "u", password: "proxy-pw", ca_certificate: CA });
    expect(() => secretProxy({ NOTTE_SECRET_PROXY_HOSTS: "a.example.com", NOTTE_SECRET_PROXY_SERVER: "https://u:p@proxy.example.com" })).toThrow(/credentials/);
    expect(() => secretProxy({ NOTTE_SECRET_PROXY_HOSTS: "a.example.com", NOTTE_SECRET_PROXY_CA: "-----BEGIN PRIVATE KEY-----" })).toThrow(/private key/);

    const status = secretProxyStatus({ NOTTE_SECRET_PROXY_HOSTS: "bank.example.com", NOTTE_SECRET_PROXY_SERVER: "https://proxy.example.com:443", NOTTE_SECRET_PROXY_PASSWORD: "proxy-pw", NOTTE_SECRET_PROXY_CA: CA });
    expect(status).toEqual({ on: true, hosts: ["bank.example.com"], bad: [], server: "proxy.example.com" });
    expect(JSON.stringify(status)).not.toMatch(/proxy-pw|CERTIFICATE/);
  });

  it("routes the listed hosts of agent sessions through the proxy, and leaves sessions alone when off", async () => {
    const { startAgentSession } = await import("@/lib/notte");
    await startAgentSession("profile_1");
    expect(fake.starts.at(-1)).not.toHaveProperty("proxies");

    process.env.NOTTE_SECRET_PROXY_HOSTS = "bank.example.com";
    await startAgentSession("profile_1");
    expect(fake.starts.at(-1)!.proxies).toEqual([{ type: "notte" }, { type: "secret", hosts: ["bank.example.com"] }]);
  });
});

describe("tab registry", () => {
  it("has unique ids, logins first, and a component per tab", async () => {
    const { SETTINGS_TABS } = await import("@/app/settings/tabs");
    const ids = SETTINGS_TABS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(["logins", "approvals", "keys", "memory"]);
    for (const t of SETTINGS_TABS) expect(typeof t.Panel).toBe("function");
  });
});

describe("signing in from the vault", () => {
  it("swaps the ask-the-human steps for vault placeholders, and says to sign back in when the session expires", async () => {
    const { chatTask } = await import("@/lib/react-agent/tasks");
    const plain = chatTask("pay-bill", "parabank").task;
    expect(plain).toContain("Call ask_user once with");
    const t = chatTask("pay-bill", "parabank", { username: "{{secret:vault.username}}", password: "{{secret:vault.password}}" }).task;
    expect(t).toContain("{{secret:vault.username}}");
    expect(t).toContain("{{secret:vault.password}}");
    expect(t).toMatch(/session expired/);
    expect(t).not.toContain("Call ask_user once with");
    expect(t).toContain("Bay Power & Light"); // the rest of the task is unchanged
  });

  it("signs in, and back in after the session expires, with the saved login and without asking", async () => {
    const PASSWORD = "Vault-Only-pw!9";
    const { saveLogin } = await import("@/lib/vault");
    const { startChatRun } = await import("@/lib/react-agent/start");
    const { chatEvents } = await import("@/lib/react-agent/chat");
    await saveLogin({ url: "https://parabank.parasoft.com", purpose: "bank", username: "demo-user", password: PASSWORD });

    const bank = new FakeParaBank();
    bank.users.set("demo-user", PASSWORD);
    const signIn: Decision[] = [
      { tool: "fill", input: { target: 'input[name="username"]', value: "{{secret:vault.username}}" } },
      { tool: "fill", input: { target: 'input[name="password"]', value: "{{secret:vault.password}}" } },
      { tool: "click", input: { target: 'input[value="Log In"]' } },
      { tool: "save_login", input: { note: "signed in" } },
    ];
    const seen: BrainContext[] = [];
    const steps: Array<Decision | (() => Decision)> = [
      ...signIn,
      () => ((bank.loggedIn = false), { tool: "goto", input: { url: "https://parabank.parasoft.com/parabank/overview.htm" } }), // the session expires
      ...signIn,
      { tool: "finish", input: { success: true, summary: "Signed in." } },
    ];
    let i = 0;
    const started = startChatRun(
      "connect",
      {
        openBrowser: async () => ({ browser: bank, sessionId: "sess_fake", viewerUrl: "https://viewer.example/embed" }),
        profileId: async () => "profile_fake",
        brain: { decide: async (ctx) => (seen.push(JSON.parse(JSON.stringify(ctx))), ((s) => (typeof s === "function" ? s() : s))(steps[i++])) },
        learn: false,
        waits: { pollMs: 10, answerTimeoutMs: 2000, approvalWaitMs: 2000, commitSettleMs: 0, verifyRetryMs: 0 },
      },
      "parabank",
    );
    const run = await started.done!;

    expect(run.status).toBe("succeeded");
    expect(seen[0].task).toContain("{{secret:vault.password}}");
    expect(JSON.stringify(seen)).not.toContain(PASSWORD);
    expect(bank.typed.filter((t) => t.value === PASSWORD)).toHaveLength(2); // the real value reached the page twice
    expect(bank.saved).toBe(2);
    expect(chatEvents(run.id).filter((e) => e.kind === "ask")).toHaveLength(0); // never asked the human
    expect(fs.readFileSync(path.join(env.dir, "db.json"), "utf8")).not.toContain(PASSWORD);
    // The only traffic is the (stubbed) Photon "Done" text, and it carries no secret.
    expect(sent.length).toBeGreaterThan(0);
    for (const r of sent) {
      expect(new URL(r.url).hostname).toBe("api.photon.codes");
      expect(r.body).not.toContain(PASSWORD);
    }
  }, 15_000);
});
