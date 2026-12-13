// The Wallet as the app shows it: logins (site + username), payment methods (label, last 4, expiry), no secrets.
import { walletSummary } from "@/lib/wallet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(walletSummary());
}
