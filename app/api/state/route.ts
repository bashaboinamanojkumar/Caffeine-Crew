import { viewerAspectRatio } from "@/lib/notte";
import { read } from "@/lib/store";
import { chores } from "@/lib/agent/chores";
import { getLimits } from "@/lib/trust/limits";

export const runtime = "nodejs";

export async function GET() {
  const db = read();
  return Response.json({
    aspectRatio: viewerAspectRatio(),
    chores: chores.filter((c) => !c.template).map(({ id, title, loginUrl }) => ({ id, title, loginUrl })),
    sites: db.sites,
    runs: db.runs.slice(-5).reverse().map(({ steps, ...r }) => ({ ...r, stepCount: steps.length })),
    // Procedural memories are the lessons now (lib/memory.ts); the old list until the first memory read migrates it.
    lessons: db.memoryMigrated
      ? (db.memories ?? []).filter((m) => m.type === "procedural" && !m.archived).slice(-8).reverse().map((m) => ({ text: m.content }))
      : db.lessons.slice(-8).reverse(),
    messages: db.messages.slice(-6).reverse(),
    limits: { maxPerPaymentUsd: getLimits().maxPerPaymentUsd, maxDailyUsd: getLimits().maxDailyUsd },
  });
}
