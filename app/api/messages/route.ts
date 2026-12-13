// The web chat: a message typed in the app. Same pipeline as iMessage/SMS and email (lib/inbound.ts).
// No conversationId = a new conversation.
import { handleInbound } from "@/lib/inbound";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { text?: unknown; conversationId?: unknown };
  if (typeof body.text !== "string" || !body.text.trim()) return Response.json({ error: "Say something, e.g. “pay my electric bill, up to $50”." }, { status: 400 });
  try {
    const r = await handleInbound({ channel: "web", text: body.text, conversationId: typeof body.conversationId === "string" ? body.conversationId : undefined });
    return Response.json(r);
  } catch (e) {
    console.error("[messages]", e instanceof Error ? e.message : e);
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
