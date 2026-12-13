// The agent's memory: one store, three types, temporal decay.
//
//   episodic    what happened in past runs     "Dec 13: paid Bay Power & Light $42.50. A one-time code was needed."
//   semantic    stable facts and preferences   "The electric bill payee is Bay Power & Light. I prefer email approvals."
//   procedural  how-to lessons                 "On Bay Bank, Bill Pay is under Transfers; wait for the confirmation number."
//
// Relevance = importance × 2^(−age / half-life), with a half-life per type: episodes fade in days,
// facts in weeks, how-to lessons in months. Age counts from the last time the item was used or edited,
// and each use also raises its importance a little. Items whose relevance falls below ARCHIVE_BELOW are
// archived (hidden from the agent, kept for the user to restore), never deleted. Pinned items never decay.
//
// Never holds a password, one-time code, key or token: every write passes through redactForMemory().
// Lives in db.json next to everything else (lib/store.ts). The clock is injectable for tests.
import { read, update, id as newId, type Memory, type MemoryType } from "./store";
import { MASK, redact, redactAllSecrets } from "./react-agent/secrets";

export type { Memory, MemoryType };
export const MEMORY_TYPES: readonly MemoryType[] = ["episodic", "semantic", "procedural"] as const;
export const HALF_LIFE_DAYS: Record<MemoryType, number> = { episodic: 7, semantic: 30, procedural: 90 };
/** Below this relevance an unpinned item is archived. 0.1 ≈ a little over 3 half-lives at full importance. */
export const ARCHIVE_BELOW = 0.1;
/** How many items of each type go into the agent's context at run start. */
export const TOP_K: Record<MemoryType, number> = { episodic: 3, semantic: 5, procedural: 8 };
/** Each use closes this share of the gap to importance 1. */
export const REINFORCE = 0.2;
export const DEFAULT_IMPORTANCE: Record<MemoryType, number> = { episodic: 0.6, semantic: 0.8, procedural: 0.7 };
const MAX_CONTENT = 500;
const DAY = 86_400_000;

// ---- clock -------------------------------------------------------------------------------------
let clock: () => number = () => Date.now();
/** Tests pass a fake clock; call with no argument to go back to the real one. */
export function setMemoryClock(fn?: () => number) {
  clock = fn ?? (() => Date.now());
}
const nowIso = () => new Date(clock()).toISOString();

// ---- decay math (pure) -------------------------------------------------------------------------
/** When the decay clock last restarted: last use, else last edit, else creation. */
export function lastTouched(m: Memory): number {
  return Math.max(Date.parse(m.createdAt), Date.parse(m.updatedAt), m.lastUsedAt ? Date.parse(m.lastUsedAt) : 0);
}

/** importance × 2^(−age/half-life). Pinned: importance, forever. */
export function relevance(m: Memory, nowMs: number): number {
  if (m.pinned) return m.importance;
  const ageDays = Math.max(0, nowMs - lastTouched(m)) / DAY;
  return m.importance * Math.pow(2, -ageDays / HALF_LIFE_DAYS[m.type]);
}

/** Share of the item's strength left after decay, 0..1. What the UI's decay bar shows. */
export function decayFactor(m: Memory, nowMs: number): number {
  return m.importance > 0 ? relevance(m, nowMs) / m.importance : 0;
}

/** A use: restart the decay clock and move importance a step toward 1. */
export function reinforce(m: Memory, nowMs: number): Memory {
  m.lastUsedAt = new Date(nowMs).toISOString();
  m.uses = (m.uses ?? 0) + 1;
  m.importance = round(m.importance + (1 - m.importance) * REINFORCE);
  return m;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** Archive every unpinned item that has faded below the threshold. Returns the ids it archived. */
export function sweep(items: Memory[], nowMs: number): string[] {
  const archived: string[] = [];
  for (const m of items) {
    if (m.archived || m.pinned) continue;
    if (relevance(m, nowMs) < ARCHIVE_BELOW) {
      m.archived = true;
      m.archivedAt = new Date(nowMs).toISOString();
      archived.push(m.id);
    }
  }
  return archived;
}

// ---- retrieval ranking (pure) ------------------------------------------------------------------
const STOP = new Set("a an and are as at be by for from has have in is it of on or that the this to was were will with you your i my me".split(" "));
export const tokens = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9$.]+/).map((t) => t.replace(/\.+$/, "")).filter((t) => t.length > 1 && !STOP.has(t)));

/** relevance × (1 + share of the query's words the item mentions). Decay decides most; topic breaks ties. */
export function score(m: Memory, query: string, nowMs: number): number {
  const q = tokens(query);
  if (!q.size) return relevance(m, nowMs);
  const c = tokens(m.content);
  let shared = 0;
  for (const t of q) if (c.has(t)) shared++;
  return relevance(m, nowMs) * (1 + Math.min(1, shared / Math.min(q.size, 4)));
}

/** Top k per type among live items that apply here (no scope, or this scope). Stable order. */
export function rank(items: Memory[], opts: { query: string; scope?: string; userId?: string; k?: Partial<Record<MemoryType, number>> }, nowMs: number): Memory[] {
  const k = { ...TOP_K, ...opts.k };
  const live = items.filter((m) => !m.archived && (!opts.userId || m.userId === opts.userId) && (!m.scope || !opts.scope || m.scope === opts.scope));
  return MEMORY_TYPES.flatMap((type) =>
    live
      .filter((m) => m.type === type)
      .map((m) => ({ m, s: score(m, opts.query, nowMs) }))
      .sort((a, b) => b.s - a.s || lastTouched(b.m) - lastTouched(a.m) || a.m.id.localeCompare(b.m.id))
      .slice(0, k[type])
      .map((x) => x.m),
  );
}

// ---- secrets never go in -----------------------------------------------------------------------
const PATTERNS: Array<[RegExp, (...g: string[]) => string]> = [
  // {{secret:...}} placeholders mean nothing in a later run.
  [/\{\{secret:[^}]*\}\}/g, () => MASK],
  // "password: hunter2", "passcode is 1234"
  [/\b(password|passwd|pwd|passphrase|passcode)(\s*(?:is|was|=|:)\s*)(\S+)/gi, (_, k, sep) => `${k}${sep}${MASK}`],
  // "OTP 493817", "code was 4931", "PIN: 1234". The value must hold a digit, so "OTP was needed" stays.
  [/\b(otp|one[- ]time (?:pass)?code|verification code|security code|2fa code|sms code|auth(?:entication)? code|pin|code)(\s*(?:is|was|=|:)?\s*)([A-Za-z0-9-]*\d[A-Za-z0-9-]*)/gi, (_, k, sep) => `${k}${sep}${MASK}`],
  // API keys and tokens.
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/g, () => `Bearer ${MASK}`],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, () => MASK],
  [/\b(?:ntt|ghp|gho|github_pat|xox[abprs])[_-][A-Za-z0-9_-]{10,}/g, () => MASK],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, () => MASK],
  // 2FA seeds (base32) and long random strings.
  [/\b[A-Z2-7]{16,}={0,6}(?![A-Za-z0-9])/g, () => MASK],
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, () => MASK],
  // Card and social security numbers.
  [/\b(?:\d[ -]?){12,18}\d\b/g, () => MASK],
  [/\b\d{3}-\d{2}-\d{4}\b/g, () => MASK],
];

/** Mask anything shaped like a password, one-time code, key, token, card or SSN. */
export function scrubSecrets(text: string): string {
  return PATTERNS.reduce((t, [re, fn]) => t.replace(re, fn as (...a: string[]) => string), text);
}

/**
 * The redaction every memory write goes through: this run's secrets (lib/react-agent/secrets.ts),
 * any other live run's secrets, then the shape-based scrub above.
 */
export function redactForMemory(text: string, runId?: string): string {
  const own = runId ? redact(runId, text) : text;
  return scrubSecrets(redactAllSecrets({ t: own }).t).replace(/\s+/g, " ").trim().slice(0, MAX_CONTENT);
}

export const holdsSecret = (text: string, runId?: string) => redactForMemory(text, runId) !== text.replace(/\s+/g, " ").trim().slice(0, MAX_CONTENT);

// ---- store -------------------------------------------------------------------------------------
type DBish = { memories?: Memory[]; lessons: { choreId: string; text: string; fromRunId: string; at: string }[]; memoryMigrated?: boolean };

/** One-time: the old "lessons" list becomes procedural memories, scoped to their chore. */
function ensure(db: DBish): Memory[] {
  db.memories ??= [];
  if (!db.memoryMigrated) {
    db.memoryMigrated = true;
    for (const l of db.lessons) {
      db.memories.push({
        id: newId("mem"),
        userId: "me",
        type: "procedural",
        content: redactForMemory(l.text),
        source: l.fromRunId,
        scope: l.choreId,
        createdAt: l.at,
        updatedAt: l.at,
        importance: DEFAULT_IMPORTANCE.procedural,
        uses: 0,
      });
    }
  }
  return db.memories;
}

export type MemoryView = Memory & { relevance: number; decay: number; halfLifeDays: number };
export const view = (m: Memory, nowMs = clock()): MemoryView => ({ ...m, relevance: round(relevance(m, nowMs)), decay: round(decayFactor(m, nowMs)), halfLifeDays: HALF_LIFE_DAYS[m.type] });

/** Every item for the UI, newest first. Archives faded items on the way. */
export function listMemories(opts: { userId?: string; type?: MemoryType; archived?: boolean } = {}): MemoryView[] {
  const t = clock();
  return update((db) => {
    const all = ensure(db);
    sweep(all, t);
    return all
      .filter((m) => (!opts.userId || m.userId === opts.userId) && (!opts.type || m.type === opts.type) && (opts.archived === undefined || Boolean(m.archived) === opts.archived))
      .sort((a, b) => lastTouched(b) - lastTouched(a))
      .map((m) => view(m, t));
  });
}

export type NewMemory = { type: MemoryType; content: string; source: string; userId?: string; scope?: string; importance?: number; pinned?: boolean; runId?: string };

/**
 * Add an item, after redaction. The same content (ignoring case and spacing) already there, in the same
 * type and scope, is reinforced and restored instead of duplicated. Returns undefined if nothing is left
 * after redaction.
 */
export function addMemory(input: NewMemory): Memory | undefined {
  const content = redactForMemory(input.content, input.runId);
  if (!content || content === MASK) return undefined;
  const t = clock();
  const at = new Date(t).toISOString();
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9$]+/g, " ").trim();
  return update((db) => {
    const all = ensure(db);
    const same = all.find((m) => m.type === input.type && (m.scope ?? "") === (input.scope ?? "") && (m.userId === (input.userId ?? "me")) && key(m.content) === key(content));
    if (same) {
      same.archived = false;
      delete same.archivedAt;
      return reinforce(same, t);
    }
    const m: Memory = {
      id: newId("mem"),
      userId: input.userId ?? "me",
      type: input.type,
      content,
      source: input.source,
      ...(input.scope ? { scope: input.scope } : {}),
      createdAt: at,
      updatedAt: at,
      importance: clamp01(input.importance ?? DEFAULT_IMPORTANCE[input.type]),
      uses: 0,
      ...(input.pinned ? { pinned: true } : {}),
    };
    all.push(m);
    return m;
  });
}

export type MemoryPatch = Partial<Pick<Memory, "content" | "type" | "importance" | "pinned" | "archived" | "scope">>;

/** Edit an item. Editing content or restoring from the archive restarts its decay clock. */
export function updateMemory(memoryId: string, patch: MemoryPatch): Memory | undefined {
  const t = clock();
  return update((db) => {
    const m = ensure(db).find((x) => x.id === memoryId);
    if (!m) return undefined;
    if (patch.content !== undefined) {
      const c = redactForMemory(patch.content);
      if (!c) throw new Error("Memory content can't be empty.");
      m.content = c;
      m.updatedAt = new Date(t).toISOString();
    }
    if (patch.type && MEMORY_TYPES.includes(patch.type)) m.type = patch.type;
    if (typeof patch.importance === "number" && Number.isFinite(patch.importance)) m.importance = clamp01(patch.importance);
    if (typeof patch.pinned === "boolean") m.pinned = patch.pinned || undefined;
    if (patch.scope !== undefined) m.scope = patch.scope || undefined;
    if (patch.archived === false && m.archived) {
      m.archived = undefined;
      m.archivedAt = undefined;
      m.updatedAt = new Date(t).toISOString();
    } else if (patch.archived === true && !m.archived) {
      m.archived = true;
      m.archivedAt = new Date(t).toISOString();
    }
    return m;
  });
}

export function deleteMemory(memoryId: string): boolean {
  return update((db) => {
    const all = ensure(db);
    const i = all.findIndex((m) => m.id === memoryId);
    if (i < 0) return false;
    all.splice(i, 1);
    return true;
  });
}

/**
 * What the agent remembers going into a run: the top items per type for this chore and task.
 * Each one returned counts as a use and is reinforced. Archives faded items first.
 */
export function recall(opts: { query: string; scope?: string; userId?: string; k?: Partial<Record<MemoryType, number>> }): { items: Memory[]; archived: string[] } {
  const t = clock();
  return update((db) => {
    const all = ensure(db);
    const archived = sweep(all, t);
    const items = rank(all, opts, t).map((m) => reinforce(m, t));
    return { items: items.map((m) => ({ ...m })), archived };
  });
}

/** Read-only peek, no reinforcement: e.g. "lessons we already have" for the learner's prompt. */
export function peek(opts: { type?: MemoryType; scope?: string; userId?: string }): Memory[] {
  const db = read() as unknown as DBish;
  const all = db.memories ?? [];
  return all.filter((m) => !m.archived && (!opts.type || m.type === opts.type) && (!opts.userId || m.userId === opts.userId) && (!opts.scope || !m.scope || m.scope === opts.scope));
}

const LABEL: Record<MemoryType, string> = { procedural: "How-to", semantic: "Fact", episodic: "Past run" };
/** Lines for the agent's prompt, one per item, labeled by type. */
export const asContext = (items: Memory[]) => items.map((m) => `${LABEL[m.type]}: ${m.content}`);

export { nowIso as memoryNow };
