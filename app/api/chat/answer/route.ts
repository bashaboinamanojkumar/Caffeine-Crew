// The human answers a form or hand-off card in the chat. Passwords and codes in the body go to memory
// only (lib/react-agent/secrets.ts); never log this request's body.
import { answerEvent } from "@/lib/react-agent/chat";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { runId?: unknown; eventId?: unknown; action?: unknown; values?: unknown };
  const { runId, eventId, action } = body;
  if (typeof runId !== "string" || typeof eventId !== "string" || (action !== "submit" && action !== "done" && action !== "cancel"))
    return Response.json({ error: "Expected runId, eventId and action (submit, done or cancel)." }, { status: 400 });
  const values = body.values && typeof body.values === "object" ? (body.values as Record<string, unknown>) : {};
  const r = answerEvent(runId, eventId, action, values, "web");
  return r.ok ? Response.json({ ok: true }) : Response.json({ error: r.reason }, { status: 409 });
}
