import pkg from "@/package.json";

export const runtime = "nodejs";

// Liveness check for uptime monitors and deploy probes. proxy.ts leaves it open without APP_TOKEN.
export function GET() {
  return Response.json({ ok: true, version: pkg.version });
}
