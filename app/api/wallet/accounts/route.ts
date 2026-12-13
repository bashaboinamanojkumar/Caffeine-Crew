// Link a bank account a site already holds (e.g. Bay Bank checking). No secret: the agent picks it on that site.
import { addBankAccount } from "@/lib/wallet";

export const runtime = "nodejs";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    return Response.json(addBankAccount({ label: str(b.label), site: str(b.site), last4: str(b.last4) || undefined }));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't add the account." }, { status: 400 });
  }
}
