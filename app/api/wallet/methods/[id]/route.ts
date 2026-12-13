// Remove a payment method (a card is also deleted from the Notte vault).
import { removePaymentMethod } from "@/lib/wallet";

export const runtime = "nodejs";

export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (await removePaymentMethod(id)) ? Response.json({ ok: true }) : Response.json({ error: "not found" }, { status: 404 });
}
