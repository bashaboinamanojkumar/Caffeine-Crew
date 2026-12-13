// Opens a chat run's trace in traceroot: /api/chat/trace?runId=... redirects to the trace's page on
// app.traceroot.ai. The run stores only the trace id; the link comes from traceroot itself.
import { read } from "@/lib/store";
import { traceUrl } from "@/lib/tracing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const page = (body: string, status: number) =>
  new Response(`<!doctype html><meta charset="utf-8"><title>Trace</title><body style="font:15px system-ui;padding:2rem">${body}</body>`, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });

export async function GET(req: Request) {
  const runId = new URL(req.url).searchParams.get("runId") ?? "";
  const run = read().runs.find((r) => r.id === runId);
  if (!run?.traceId) return page("This run has no trace. Tracing is on only when TRACEROOT_API_KEY is set.", 404);
  const url = await traceUrl(run.traceId, 4000);
  if (!url) return page(`Trace <code>${run.traceId}</code> isn't in traceroot yet. Spans are sent when the run ends; try again in a few seconds.`, 404);
  return Response.redirect(url, 302);
}
