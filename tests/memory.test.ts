// Agent memory (lib/memory.ts): decay math, reinforcement, archive threshold, pinning, retrieval ranking,
// redaction of every write, the CRUD routes, and the learn-from-run path. Fake clock, temp db, no network.
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const vars = { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "memory-")), TRACEROOT_API_KEY: "" };
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  return { dir: vars.DATA_DIR, saved };
});

import {
  ARCHIVE_BELOW,
  HALF_LIFE_DAYS,
  addMemory,
  decayFactor,
  deleteMemory,
  listMemories,
  rank,
  recall,
  redactForMemory,
  reinforce,
  relevance,
  scrubSecrets,
  setMemoryClock,
  sweep,
  updateMemory,
  type Memory,
} from "@/lib/memory";
import { update, read, type Run } from "@/lib/store";
import { putSecret, clearSecrets, MASK } from "@/lib/react-agent/secrets";
import { learnFromRun, recallForRun, episodeFor, lessonsFor } from "@/lib/agent/learn";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-13T12:00:00Z");
let t = T0;
const tick = (days: number) => (t += days * DAY);

const mem = (over: Partial<Memory> = {}): Memory => ({
  id: over.id ?? "mem_x",
  userId: "me",
  type: "episodic",
  content: "paid Bay Power",
  source: "user",
  createdAt: new Date(T0).toISOString(),
  updatedAt: new Date(T0).toISOString(),
  importance: 1,
  uses: 0,
  ...over,
});

beforeEach(() => {
  t = T0;
  setMemoryClock(() => t);
  fs.rmSync(path.join(env.dir, "db.json"), { force: true });
});
afterEach(() => setMemoryClock());
afterAll(() => {
  fs.rmSync(env.dir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(env.saved)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

describe("decay math", () => {
  it("halves every half-life, per type", () => {
    for (const type of ["episodic", "semantic", "procedural"] as const) {
      const m = mem({ type });
      expect(relevance(m, T0)).toBe(1);
      expect(relevance(m, T0 + HALF_LIFE_DAYS[type] * DAY)).toBeCloseTo(0.5, 10);
      expect(relevance(m, T0 + 2 * HALF_LIFE_DAYS[type] * DAY)).toBeCloseTo(0.25, 10);
    }
  });

  it("episodic fades fastest, procedural slowest", () => {
    const at = T0 + 14 * DAY;
    const [e, s, p] = (["episodic", "semantic", "procedural"] as const).map((type) => relevance(mem({ type }), at));
    expect(e).toBeLessThan(s);
    expect(s).toBeLessThan(p);
  });

  it("scales with importance, and the decay bar is the share left", () => {
    const m = mem({ importance: 0.6 });
    const at = T0 + HALF_LIFE_DAYS.episodic * DAY;
    expect(relevance(m, at)).toBeCloseTo(0.3, 10);
    expect(decayFactor(m, at)).toBeCloseTo(0.5, 10);
  });

  it("a pinned item never decays", () => {
    const m = mem({ pinned: true, importance: 0.7 });
    expect(relevance(m, T0 + 3650 * DAY)).toBe(0.7);
  });
});

describe("reinforcement", () => {
  it("a use restarts the clock and raises importance toward 1", () => {
    const m = mem({ importance: 0.5 });
    const later = T0 + 7 * DAY;
    expect(relevance(m, later)).toBeCloseTo(0.25, 10);
    reinforce(m, later);
    expect(m.uses).toBe(1);
    expect(m.importance).toBeCloseTo(0.6, 10);
    expect(m.lastUsedAt).toBe(new Date(later).toISOString());
    expect(relevance(m, later)).toBeCloseTo(0.6, 10);
    reinforce(m, later);
    expect(m.importance).toBeLessThanOrEqual(1);
    expect(m.importance).toBeCloseTo(0.68, 10);
  });
});

describe("archive threshold", () => {
  it("archives below the threshold, not before, and never deletes", () => {
    const items = [mem({ id: "a", importance: 1 }), mem({ id: "b", importance: 1, pinned: true })];
    // 1 × 2^(−d/7) < 0.1 once d > 7·log2(10) ≈ 23.25 days.
    expect(sweep(items, T0 + 23 * DAY)).toEqual([]);
    expect(sweep(items, T0 + 24 * DAY)).toEqual(["a"]);
    expect(items).toHaveLength(2);
    expect(items[0].archived).toBe(true);
    expect(items[1].archived).toBeUndefined();
    expect(relevance(items[0], T0 + 24 * DAY)).toBeLessThan(ARCHIVE_BELOW);
  });

  it("listing archives faded items in the store; restoring brings them back fresh", () => {
    const m = addMemory({ type: "episodic", content: "Paid Bay Power $42.50", source: "run_1" })!;
    tick(30);
    expect(listMemories({ archived: false })).toHaveLength(0);
    const [archived] = listMemories({ archived: true });
    expect(archived.id).toBe(m.id);
    expect(archived.archivedAt).toBe(new Date(t).toISOString());
    updateMemory(m.id, { archived: false });
    const [back] = listMemories({ archived: false });
    expect(back.id).toBe(m.id);
    expect(back.decay).toBe(1);
  });

  it("archived items are not recalled", () => {
    addMemory({ type: "semantic", content: "Electric payee is Bay Power", source: "user" });
    tick(200);
    expect(recall({ query: "pay the electric bill" }).items).toHaveLength(0);
  });
});

describe("pinning", () => {
  it("a pinned item survives a year and is still recalled at full strength", () => {
    const m = addMemory({ type: "semantic", content: "I prefer email approvals", source: "user" })!;
    updateMemory(m.id, { pinned: true });
    tick(365);
    const { items, archived } = recall({ query: "approvals" });
    expect(archived).toEqual([]);
    expect(items.map((x) => x.id)).toEqual([m.id]);
  });
});

describe("retrieval ranking", () => {
  it("ranks by decayed relevance, boosts topic matches, and keeps top k per type", () => {
    const items = [
      mem({ id: "old", type: "procedural", content: "Bill Pay is under Transfers", createdAt: new Date(T0 - 90 * DAY).toISOString(), updatedAt: new Date(T0 - 90 * DAY).toISOString() }),
      mem({ id: "new", type: "procedural", content: "Wait for the confirmation number" }),
      mem({ id: "topic", type: "procedural", content: "Electric bill payee needs the account 13344", importance: 0.7 }),
      mem({ id: "f1", type: "semantic", content: "I like tea" }),
      mem({ id: "e1", type: "episodic", content: "Paid the electric bill", createdAt: new Date(T0 - 1 * DAY).toISOString(), updatedAt: new Date(T0 - 1 * DAY).toISOString() }),
      mem({ id: "e2", type: "episodic", content: "Paid the gym", createdAt: new Date(T0 - 2 * DAY).toISOString(), updatedAt: new Date(T0 - 2 * DAY).toISOString() }),
    ];
    const ids = rank(items, { query: "pay the electric bill", k: { episodic: 1, procedural: 2 } }, T0).map((m) => m.id);
    // procedural: "topic" (0.7 × 5/3, two of three query words) beats "new" (1.0, no match); "old" (0.5) is cut by k=2.
    expect(ids).toEqual(["e1", "f1", "topic", "new"]);
  });

  it("only items for this chore, or for every chore", () => {
    const items = [mem({ id: "a", scope: "pay-electric-bill" }), mem({ id: "b", scope: "cancel-gym" }), mem({ id: "c" })];
    expect(rank(items, { query: "", scope: "pay-electric-bill" }, T0).map((m) => m.id).sort()).toEqual(["a", "c"]);
  });

  it("is deterministic on ties", () => {
    const items = [mem({ id: "b" }), mem({ id: "a" }), mem({ id: "c" })];
    expect(rank(items, { query: "" }, T0).map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  it("recall reinforces what it returns", () => {
    const m = addMemory({ type: "procedural", content: "Bill Pay is under Transfers", source: "user", importance: 0.5 })!;
    tick(1);
    const { items } = recall({ query: "bill pay" });
    expect(items[0].uses).toBe(1);
    expect(items[0].importance).toBeCloseTo(0.6, 10);
    expect(read().memories!.find((x) => x.id === m.id)!.lastUsedAt).toBe(new Date(t).toISOString());
  });
});

describe("redaction: secrets never go into memory", () => {
  it("masks a live secret of the run", () => {
    putSecret("run_sec", "ask_1.otp", "493817");
    putSecret("run_sec", "ask_1.password", "Tr0ub4dor&3");
    try {
      const m = addMemory({ type: "episodic", content: "Typed Tr0ub4dor&3 then 493817 and it worked", source: "run_sec", runId: "run_sec" })!;
      expect(m.content).not.toContain("493817");
      expect(m.content).not.toContain("Tr0ub4dor&3");
      expect(m.content).toContain(MASK);
    } finally {
      clearSecrets("run_sec");
    }
  });

  it("masks passwords, codes, keys, tokens, 2FA seeds and card numbers by shape", () => {
    const raw =
      "password: hunter22. OTP 493817. code was 7731. Bearer abc.def.ghi sk-proj-abcdefghijklmnop12345 seed JBSWY3DPEHPK3PXP card 4111 1111 1111 1111 {{secret:ask_1.password}}";
    const out = scrubSecrets(raw);
    for (const s of ["hunter22", "493817", "7731", "abc.def.ghi", "sk-proj-abcdefghijklmnop12345", "JBSWY3DPEHPK3PXP", "4111 1111 1111 1111", "{{secret:"]) expect(out).not.toContain(s);
  });

  it("leaves ordinary memories alone", () => {
    for (const s of ["Paid Bay Power & Light $42.50 on Dec 13. A one-time code was needed.", "OTP was needed", "On Bay Bank, Bill Pay is under Transfers; wait for the confirmation number."])
      expect(redactForMemory(s)).toBe(s);
  });

  it("edits are redacted too", () => {
    const m = addMemory({ type: "semantic", content: "Payee is Bay Power", source: "user" })!;
    expect(updateMemory(m.id, { content: "my pin is 1234" })!.content).not.toContain("1234");
  });
});

describe("CRUD routes", () => {
  const url = (q = "") => `http://x/api/memory${q}`;
  const json = (method: string, body: unknown, q = "") => new Request(url(q), { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

  it("create, list by type, edit, pin, archive, restore, delete", async () => {
    const { GET, POST, PATCH, DELETE } = await import("@/app/api/memory/route");
    const created = await POST(json("POST", { type: "semantic", content: "Electric bill payee is Bay Power & Light" }));
    expect(created.status).toBe(201);
    const { item } = await created.json();
    expect(item).toMatchObject({ type: "semantic", source: "user", decay: 1, halfLifeDays: 30 });

    await POST(json("POST", { type: "procedural", content: "Bill Pay is under Transfers" }));
    const list = await (await GET(new Request(url("?type=semantic")))).json();
    expect(list.items.map((m: Memory) => m.id)).toEqual([item.id]);
    expect(list.halfLifeDays).toEqual(HALF_LIFE_DAYS);

    const edited = await (await PATCH(json("PATCH", { content: "Electric payee: Bay Power & Light", pinned: true }, `?id=${item.id}`))).json();
    expect(edited.item).toMatchObject({ content: "Electric payee: Bay Power & Light", pinned: true });

    tick(400);
    const all = await (await GET(new Request(url("?archived=0")))).json();
    expect(all.items.map((m: Memory) => m.id)).toEqual([item.id]); // pinned survives, the lesson archived

    const archived = await (await GET(new Request(url("?archived=1")))).json();
    expect(archived.items).toHaveLength(1);
    await PATCH(json("PATCH", { archived: false }, `?id=${archived.items[0].id}`));
    expect((await (await GET(new Request(url("?archived=0")))).json()).items).toHaveLength(2);

    expect((await DELETE(new Request(url(`?id=${item.id}`), { method: "DELETE" }))).status).toBe(200);
    expect((await DELETE(new Request(url(`?id=${item.id}`), { method: "DELETE" }))).status).toBe(404);
    expect((await (await GET(new Request(url()))).json()).items).toHaveLength(1);
  });

  it("refuses secrets, bad types and empty content", async () => {
    const { POST, PATCH } = await import("@/app/api/memory/route");
    const r = await POST(json("POST", { type: "semantic", content: "my bank password is hunter22" }));
    expect(r.status).toBe(400);
    expect(JSON.stringify(await r.json())).not.toContain("hunter22");
    expect(JSON.stringify(read())).not.toContain("hunter22");
    expect((await POST(json("POST", { type: "feelings", content: "x" }))).status).toBe(400);
    expect((await POST(json("POST", { type: "semantic", content: "  " }))).status).toBe(400);
    const { item } = await (await POST(json("POST", { type: "semantic", content: "Payee is Bay Power" }))).json();
    expect((await PATCH(json("PATCH", { content: "OTP 123456" }, `?id=${item.id}`))).status).toBe(400);
    expect((await PATCH(json("PATCH", { pinned: true }, "?id=mem_nope"))).status).toBe(404);
  });
});

describe("learn from a run", () => {
  const run = (over: Partial<Run> = {}): Run => ({
    id: "run_ep",
    userId: "me",
    kind: "chat",
    choreId: "pay-electric-bill",
    status: "succeeded",
    steps: [
      { at: "", tool: "goto", input: {}, output: {} },
      { at: "", tool: "ask_user", input: { title: "One-time code", fields: [{ name: "otp", kind: "otp" }] }, output: {} },
    ],
    summary: "Paid the electric bill.",
    startedAt: new Date(T0).toISOString(),
    ...over,
  });

  it("writes an episode and lessons, deduplicates, and recalls them next run", async () => {
    update((db) => {
      db.runs.push(run());
      db.approvals.push({ id: "ap_1", runId: "run_ep", action: "pay", payee: "Bay Power & Light", amountUsd: 42.5, reason: "", status: "approved", createdAt: "", used: true, invoiceId: "INV-1" });
    });
    expect(episodeFor(run())).toMatch(/Paid Bay Power & Light \$42\.50 \(invoice INV-1\)\. A one-time code was needed\./);
    const lessons = await learnFromRun(run(), { lessons: async () => ["Bill Pay is under Transfers", "The OTP was 493817"] });
    expect(lessons).toHaveLength(2);
    expect(JSON.stringify(read().memories)).not.toContain("493817");
    expect(lessonsFor("pay-electric-bill")).toContain("Bill Pay is under Transfers");

    await learnFromRun(run(), { lessons: async () => ["bill pay is under transfers."] });
    expect(read().memories!.filter((m) => m.type === "procedural")).toHaveLength(2);

    const lines = await recallForRun({ id: "run_next", userId: "me", choreId: "pay-electric-bill" }, "Pay the electric bill");
    expect(lines.some((l) => l.startsWith("How-to: Bill Pay is under Transfers"))).toBe(true);
    expect(lines.some((l) => l.startsWith("Past run: ") && l.includes("Bay Power & Light $42.50"))).toBe(true);
  });

  it("the model's facts become semantic memories for every chore", async () => {
    await learnFromRun(run({ id: "run_facts" }), { lessons: async () => ({ lessons: [], facts: ["Pays bills from checking", "Card 4111 1111 1111 1111 on file"] }) });
    const facts = read().memories!.filter((m) => m.type === "semantic");
    expect(facts.map((m) => m.content)).toEqual(["Pays bills from checking", `Card ${MASK} on file`]);
    expect(facts.every((m) => m.scope === undefined && m.source === "run_facts")).toBe(true);
  });

  it("'remember that …' in the chat saves a fact; a secret is refused", async () => {
    const { handleChatText } = await import("@/lib/react-agent/handle");
    const ok = await handleChatText("Remember that I prefer email approvals");
    expect(ok.reply).toMatch(/Remembered/);
    expect(read().memories!.map((m) => [m.type, m.content, m.source])).toEqual([["semantic", "I prefer email approvals", "user"]]);
    const no = await handleChatText("remember my bank password is hunter22");
    expect(no.reply).toMatch(/won't keep passwords/);
    expect(JSON.stringify(read().memories)).not.toContain("hunter22");
  });

  it("without a model, still writes the episode", async () => {
    const lessons = vi.fn(async () => ["x"]);
    await learnFromRun(run({ id: "run_replay" }), { llm: false, lessons });
    expect(lessons).not.toHaveBeenCalled();
    expect(read().memories!.map((m) => m.type)).toEqual(["episodic"]);
  });

  it("migrates the old lessons list into procedural memories once", () => {
    update((db) => void db.lessons.push({ choreId: "pay-electric-bill", text: "Use the first account", fromRunId: "run_old", at: new Date(T0).toISOString() }));
    const first = listMemories();
    expect(first).toMatchObject([{ type: "procedural", content: "Use the first account", scope: "pay-electric-bill", source: "run_old" }]);
    expect(listMemories()).toHaveLength(1);
    deleteMemory(first[0].id);
    expect(listMemories()).toHaveLength(0);
  });
});
