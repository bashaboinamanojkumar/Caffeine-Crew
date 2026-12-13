// Set the spending limit for one purchase (the limit card in the chat). Starts the run when it fits.
import { setPurchaseLimit } from "@/lib/inbound";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { limitUsd } = (await req.json().catch(() => ({}))) as { limitUsd?: unknown };
  const n = typeof limitUsd === "string" ? Number(limitUsd.replace(/[$,\s]/g, "")) : Number(limitUsd);
  if (!Number.isFinite(n) || n <= 0) return Response.json({ error: "Enter an amount, e.g. 50." }, { status: 400 });
  return Response.json(setPurchaseLimit(id, n));
}
