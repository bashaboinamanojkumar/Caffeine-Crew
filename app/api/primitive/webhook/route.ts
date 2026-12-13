// Primitive inbound email to the agent's own address. Same pipeline as the web chat (lib/inbound.ts):
// a request, a "yes <code>" approval or a limit, from the Avatar's own addresses only. Replies go back
// in the same thread. Every email is also kept for check_inbox (receipts, one-time codes).
import { config } from "@/lib/config";
import { verifyPrimitiveSignature } from "@/lib/adapters/webhooks";
import { parseInboundEmail, type PrimitiveEvent } from "@/lib/adapters/primitive";
import { handleInbound } from "@/lib/inbound";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const raw = await req.text();
  if (!config.primitive.mock && !verifyPrimitiveSignature(config.primitive.webhookSecret, req.headers.get("primitive-signature"), raw))
    return new Response("bad signature", { status: 401 });
  let evt: PrimitiveEvent;
  try {
    evt = JSON.parse(raw) as PrimitiveEvent;
  } catch {
    return new Response("bad json", { status: 400 });
  }
  const m = parseInboundEmail(evt);
  if (m) await handleInbound({ channel: "email", text: m.text, from: m.from, subject: m.subject, eventId: m.eventId });
  return Response.json({ ok: true });
}
