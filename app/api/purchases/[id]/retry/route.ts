// "Try again" after adding a payment method to the Wallet.
import { retryPaymentMethod } from "@/lib/inbound";

export const runtime = "nodejs";

export async function POST(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return Response.json(retryPaymentMethod(id));
}
