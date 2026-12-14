// Tiny JSON-file store. Good enough for a hackathon; swap for Postgres/SQLite when you need to.
// The web app and the CLI share it, so approvals clicked in the browser unblock a CLI run.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { config } from "./config";

/**
 * The Avatar: who the agent works for. `contacts` are the only senders whose messages it obeys over
 * email or iMessage/SMS (the web app is already behind APP_TOKEN). `vaultId` is the user's Notte vault:
 * the Wallet's logins and card live there, never in this file.
 */
export type User = {
  id: string;
  name: string;
  profileId?: string;
  vaultId?: string;
  contacts?: { emails: string[]; phones: string[]; senders: string[] };
};
/** A Wallet login: only where it's for and how it's shown. The password stays in the Notte vault. */
export type WalletLogin = { url: string; host: string; username: string; addedAt: string };
/**
 * A way to pay. Card numbers, CVV and expiry live in the Notte vault; here we keep what a human needs to
 * recognise it. A bank account is one a site already holds (e.g. Bay Bank checking): the agent picks it
 * on that site, so it is only valid for purchases on that site.
 */
export type PaymentMethod = {
  id: string;
  kind: "card" | "bank_account";
  label: string;
  last4?: string;
  brand?: string;
  /** Card expiry, MM/YY. */
  exp?: string;
  /** bank_account: the site that holds it. */
  host?: string;
  addedAt: string;
};
/**
 * One purchase or bill the human asked for. Each one gets its own spending limit, set by the human
 * before the agent starts; approvals over that limit are refused without asking.
 */
export type Purchase = {
  id: string;
  conversationId: string;
  title: string;
  merchant: string;
  /** Host the purchase happens on, to match a bank account. */
  host: string;
  /** Amount the human mentioned, if any. The page decides the real amount; the approval checks it. */
  expectedUsd?: number;
  limitUsd?: number;
  paymentMethodId?: string;
  status: "needs_payment_method" | "needs_limit" | "running" | "paid" | "failed" | "cancelled";
  runId?: string;
  /** What to start once the limit is set. */
  task: { kind: "builtin"; id: "pay-bill"; target: "gym" | "parabank" } | { kind: "web"; startUrl: string; instructions: string };
  invoiceId?: string;
  createdAt: string;
  updatedAt: string;
};
/**
 * A thread with the human on one channel. Replies go back where the request came from:
 * the web chat, the same iMessage/SMS conversation (Photon space), or the same email thread.
 */
export type Conversation = {
  id: string;
  channel: "web" | "photon" | "email" | "voice";
  title: string;
  /** Sender address (email) or Photon sender id. */
  from?: string;
  spaceId?: string;
  /** Photon: the agent's own line the human texted (sent back as senderId). */
  agentLine?: string;
  subject?: string;
  /** Voice: when the call ended (ElevenLabs post-call webhook), and the newest event the caller has heard. */
  callEndedAt?: string;
  spokenEventId?: string;
  createdAt: string;
  updatedAt: string;
};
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
  conversationId?: string;
  purchaseId?: string;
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
  /** The purchase this payment belongs to, and the limit the human set for it. */
  purchaseId?: string;
  limitUsd?: number;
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
  /** The thread this belongs to. Unset on events from before conversations existed. */
  conversationId?: string;
  at: string;
  role: "user" | "agent" | "system";
  kind: "text" | "ask" | "handoff" | "approval" | "status";
  text: string;
  /** Generative UI for ask/handoff (see lib/react-agent/genui.ts). */
  ui?: import("./react-agent/genui").Surface;
  approvalId?: string;
  purchaseId?: string;
  /** Set once the human answered an ask or handoff. Secret values are masked. */
  answer?: { at: string; by: string; action: "submit" | "done" | "cancel"; values?: Record<string, string> };
};
/** Every message in or out of Photon / Primitive (or their mocks), so the UI can show the conversation. */
export type Message = {
  id: string;
  channel: "photon" | "email" | "console" | "voice";
  direction: "in" | "out";
  text: string;
  from?: string;
  at: string;
  mocked?: boolean;
  conversationId?: string;
  /** Inbound from a sender who isn't in the Avatar's contacts: stored, never acted on. */
  untrusted?: boolean;
};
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
  conversations: Conversation[];
  purchases: Purchase[];
  wallet: { logins: WalletLogin[]; paymentMethods: PaymentMethod[] };
  /** Webhook event ids already handled, so a retried delivery doesn't act twice. */
  seenEvents: string[];
  /** Where to send Photon updates. Captured from the first inbound message. */
  photonSpace?: { spaceId: string; senderId?: string };
  /** Spending limits the owner set in the Wallet; until then .env's are used (lib/trust/limits.ts). */
  limits?: { maxPerPaymentUsd: number; maxDailyUsd: number; updatedAt: string };
};

const empty = (): DB => ({
  users: [],
  sites: [],
  runs: [],
  approvals: [],
  lessons: [],
  messages: [],
  chat: [],
  conversations: [],
  purchases: [],
  wallet: { logins: [], paymentMethods: [] },
  seenEvents: [],
});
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
