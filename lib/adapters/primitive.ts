// Primitive: the agent's own email inbox (receipts, confirmation codes, approvals by email).
// THIN ADAPTER, written from https://primitive.dev docs. Not run against a live key.
// Without PRIMITIVE_API_KEY (or with PRIMITIVE_MOCK=1) mail is only logged and stored.
import { config } from "../config";
import { read, update, id, now } from "../store";

const API = "https://api.primitive.dev/v1";

export async function sendEmail(subject: string, text: string, to = config.primitive.notifyTo, conversationId?: string): Promise<void> {
  const mocked = config.primitive.mock || !to || !config.primitive.from;
  update((db) => void db.messages.push({ id: id("msg"), channel: "email", direction: "out", text: `${subject}\n${text}`, subject, ...(to ? { to } : {}), at: now(), mocked, conversationId }));
  if (mocked) {
    console.log(`[primitive:mock] to=${to || "(NOTIFY_EMAIL unset)"} ${subject}`);
    return;
  }
  const res = await fetch(`${API}/send-mail`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.primitive.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: config.primitive.from, to, subject, body_text: text }),
  });
  if (!res.ok) console.error(`[primitive] send failed: HTTP ${res.status} ${await res.text()}`);
}

/** Shape of the `email.received` webhook payload we rely on. */
export type PrimitiveEvent = {
  id?: string;
  event: string;
  email?: { id?: string; headers?: { from?: string; subject?: string; "message-id"?: string }; parsed?: { body_text?: string } };
};

/** The fields of an inbound email we act on. Only the new text: quoted replies ("> ...", "On ... wrote:") are cut. */
export function parseInboundEmail(evt: PrimitiveEvent): { text: string; from?: string; subject: string; eventId?: string } | undefined {
  if (evt.event !== "email.received") return undefined;
  const body = evt.email?.parsed?.body_text ?? "";
  const lines: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*>/.test(line) || /^On .+wrote:\s*$/.test(line.trim()) || /^-{2,}\s*Original Message/i.test(line.trim())) break;
    lines.push(line);
  }
  const subject = evt.email?.headers?.subject ?? "";
  const text = lines.join("\n").trim() || subject;
  return { text, from: evt.email?.headers?.from, subject, eventId: evt.email?.id ?? evt.email?.headers?.["message-id"] ?? evt.id };
}

export function recordInboundEmail(evt: PrimitiveEvent): string | undefined {
  if (evt.event !== "email.received") return undefined;
  const subject = evt.email?.headers?.subject ?? "";
  const body = evt.email?.parsed?.body_text ?? "";
  update((db) => void db.messages.push({ id: id("msg"), channel: "email", direction: "in", text: `${subject}\n${body}`, from: evt.email?.headers?.from, at: now() }));
  return body;
}

/** Agent tool helper: latest inbound emails (e.g. a one-time code a site just sent). */
export function latestInboundEmails(n = 3) {
  return read().messages.filter((m) => m.channel === "email" && m.direction === "in").slice(-n);
}
