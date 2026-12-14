// Optional shared-secret gate. /api/voice/ stays open: it checks VOICE_LLM_SECRET or the ElevenLabs signature itself.
// Set APP_TOKEN before you expose the app (tunnel, deploy):
// open /?token=<APP_TOKEN> once and a cookie keeps you in. Webhooks stay open; they verify signatures.
// /api/health stays open too, for uptime checks; it only returns the version.
// /gym/ (the Bay Bank practice sandbox) stays open so the agent's cloud browser can reach it; it holds fake money only.
// /slides/ (the judges' deck, a static page with no secrets) stays open too.
import { NextResponse, type NextRequest } from "next/server";

export function proxy(req: NextRequest) {
  const token = process.env.APP_TOKEN;
  const path = req.nextUrl.pathname;
  if (!token || path === "/api/health" || path.startsWith("/gym/") || path.startsWith("/slides/") || path.startsWith("/api/photon/") || path.startsWith("/api/primitive/") || path.startsWith("/api/voice/")) return NextResponse.next();
  if (req.nextUrl.searchParams.get("token") === token) {
    const res = NextResponse.redirect(new URL(path, req.url));
    res.cookies.set("app_token", token, { httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:" });
    return res;
  }
  if (req.cookies.get("app_token")?.value === token) return NextResponse.next();
  return new NextResponse("Unauthorized. Open /?token=<APP_TOKEN> once.", { status: 401 });
}

export const config = { matcher: ["/((?!_next/|favicon.ico).*)"] };
