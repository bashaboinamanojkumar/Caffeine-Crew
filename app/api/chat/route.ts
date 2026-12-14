// Chat with the ReAct agent. POST a message ("pay my electric bill", "stop", a note for the agent);
// GET the conversation, the current run and its pending approval.
import { read } from "@/lib/store";
import { getLimits } from "@/lib/trust/limits";
import { viewerAspectRatio } from "@/lib/notte";
import { handleChatText } from "@/lib/react-agent/handle";
import { chatEvents } from "@/lib/react-agent/chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown, status = 500) => Response.json({ error: e instanceof Error ? e.message : String(e) }, { status });

export async function POST(req: Request) {
  try {
    const { text } = (await req.json().catch(() => ({}))) as { text?: unknown };
    if (typeof text !== "string" || !text.trim()) return fail("Say something, e.g. “pay my electric bill”.", 400);
    return Response.json(await handleChatText(text, "web"));
  } catch (e) {
    console.error("[chat]", e instanceof Error ? e.message : e);
    return fail(e);
  }
}

export async function GET() {
  try {
    const db = read();
    const run = db.runs.filter((r) => r.kind === "chat").at(-1);
    const events = chatEvents().slice(-120);
    const approvalIds = new Set(events.map((e) => e.approvalId).filter(Boolean));
    return Response.json({
      run: run && { id: run.id, status: run.status, stopped: run.stopped, viewerUrl: run.viewerUrl, summary: run.summary, error: run.error, traceId: run.traceId, steps: run.steps.length, startedAt: run.startedAt, endedAt: run.endedAt },
      events,
      approvals: db.approvals.filter((a) => approvalIds.has(a.id)).map(({ id, payee, amountUsd, reason, status, decidedBy }) => ({ id, payee, amountUsd, reason, status, decidedBy })),
      limits: { maxPerPaymentUsd: getLimits().maxPerPaymentUsd, maxDailyUsd: getLimits().maxDailyUsd },
      aspectRatio: viewerAspectRatio(),
    });
  } catch (e) {
    return fail(e);
  }
}
