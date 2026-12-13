// Tiny JSON-file store. Good enough for a hackathon; swap for Postgres/SQLite when you need to.
// The web app and the CLI share it, so approvals clicked in the browser unblock a CLI run.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { config } from "./config";

export type User = { id: string; name: string; profileId?: string; /** Notte vault with this user's logins (lib/vault.ts). */ vaultId?: string };
export type Site = { id: string; userId: string; name: string; loginUrl: string; connectedAt?: string };
export type Step = { at: string; tool: string; input: unknown; output: unknown; blocked?: boolean };
export type Run = {
  id: string;
  userId: string;
  choreId: string;
  status: "running" | "waiting_approval" | "waiting_input" | "succeeded" | "failed";
  /** "chat" = the ReAct chat agent (lib/react-agent). Unset = the classic one-shot runner. */
  kind?: "chat";
  /** Someone said stop. The loop halts at its next check, or at once if it is waiting on a human. */
  stopRequested?: boolean;
  /** The run ended because of a stop request (status is "failed"). */
  stopped?: boolean;
  sessionId?: string;
  viewerUrl?: string;
  traceId?: string;
  steps: Step[];
  summary?: string;
  error?: string;
  startedAt: string;
  endedAt?: string;
};
export type Approval = {
  id: string;
  runId: string;
  action: string;
  payee: string;
  amountUsd: number;
  reason: string;
  status: "pending" | "approved" | "denied" | "expired";
  decidedBy?: string;
  createdAt: string;
  decidedAt?: string;
  used?: boolean;
  /** When the approval was spent on a commit click. */
  usedAt?: string;
  /** The bill this payment is for. One submitted payment per invoice (lib/trust/policy.ts checkDuplicate). */
  invoiceId?: string;
};
export type Lesson = { choreId: string; text: string; fromRunId: string; at: string };
/** See lib/memory.ts. Decay is computed from the timestamps, never stored. */
export type MemoryType = "episodic" | "semantic" | "procedural";
export type Memory = {
  id: string;
  userId: string;
  type: MemoryType;
  content: string;
  /** "user", or the id of the run that wrote it. */
  source: string;
  /** A chore id: only used on runs of that chore. Unset = everywhere. */
  scope?: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  /** Strength, 0..1. Each use moves it toward 1. */
  importance: number;
  uses: number;
  /** Never decays, never archived. */
  pinned?: boolean;
  /** Faded below the threshold (or put away by the user). Hidden from the agent, kept for the user. */
  archived?: boolean;
  archivedAt?: string;
};
/**
 * One entry in the chat with the ReAct agent (app/chat). Never holds a password or one-time code:
 * secret answers are stored as "••••" and the real values stay in memory (lib/react-agent/secrets.ts).
 */
export type ChatEvent = {
  id: string;
  runId?: string;
  at: string;
  role: "user" | "agent" | "system";
  kind: "text" | "ask" | "handoff" | "approval" | "status";
  text: string;
  /** Generative UI for ask/handoff (see lib/react-agent/genui.ts). */
  ui?: import("./react-agent/genui").Surface;
  approvalId?: string;
  /** Set once the human answered an ask or handoff. Secret values are masked. */
  answer?: { at: string; by: string; action: "submit" | "done" | "cancel"; values?: Record<string, string> };
};
/** Every message in or out of Photon / Primitive (or their mocks), so the UI can show the conversation. */
export type Message = { id: string; channel: "photon" | "email" | "console"; direction: "in" | "out"; text: string; from?: string; at: string; mocked?: boolean };
type DB = {
  users: User[];
  sites: Site[];
  runs: Run[];
  approvals: Approval[];
  /** Legacy, read once into memories as procedural items (lib/memory.ts). */
  lessons: Lesson[];
  memories?: Memory[];
  memoryMigrated?: boolean;
  messages: Message[];
  chat: ChatEvent[];
  /** Non-secret labels for vault logins, by user then domain. The secrets themselves live in the Notte vault. */
  vaultLogins?: Record<string, Record<string, import("./vault").LoginMeta>>;
  /** Where to send Photon updates. Captured from the first inbound message. */
  photonSpace?: { spaceId: string; senderId?: string };
};

const empty = (): DB => ({ users: [], sites: [], runs: [], approvals: [], lessons: [], messages: [], chat: [] });
const file = () => path.resolve(config.dataDir, "db.json");

export function read(): DB {
  try {
    return { ...empty(), ...JSON.parse(fs.readFileSync(file(), "utf8")) };
  } catch {
    return empty();
  }
}

/** Read-modify-write. Atomic rename so a crash never leaves half a file. */
export function update<T>(fn: (db: DB) => T): T {
  const db = read();
  const out = fn(db);
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, file());
  return out;
}

export const id = (prefix: string) => `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
export const now = () => new Date().toISOString();

export function getOrCreateUser(userId = "me"): User {
  return update((db) => {
    let u = db.users.find((x) => x.id === userId);
    if (!u) db.users.push((u = { id: userId, name: userId }));
    return u;
  });
}
