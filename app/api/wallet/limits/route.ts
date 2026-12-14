// The owner's spending limits: per payment and per day. Every payment is checked against them before anyone is asked.
import { getLimits, setLimits } from "@/lib/trust/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { maxPerPaymentUsd, maxDailyUsd, custom } = getLimits();
  return Response.json({ maxPerPaymentUsd, maxDailyUsd, custom });
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const r = setLimits({ maxPerPaymentUsd: b.maxPerPaymentUsd, maxDailyUsd: b.maxDailyUsd });
  return r.ok ? Response.json(r.limits) : Response.json({ error: r.reason }, { status: 400 });
}
