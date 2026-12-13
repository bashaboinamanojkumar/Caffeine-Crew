// Save the Wallet card. Number, expiry and CVV go straight to the user's Notte vault (one card per vault);
// only the label and last 4 digits are kept here. Never log this request's body.
import { setCard } from "@/lib/wallet";

export const runtime = "nodejs";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const pm = await setCard({ holder: str(b.holder), number: str(b.number), exp: str(b.exp), cvv: str(b.cvv), label: str(b.label) || undefined });
    return Response.json(pm);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't save the card." }, { status: 400 });
  }
}
