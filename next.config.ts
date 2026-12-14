import type { NextConfig } from "next";

const config: NextConfig = {
  // Emit a self-contained server at .next/standalone for the Docker image.
  output: "standalone",
  // Keep server-only SDKs out of the client bundle.
  serverExternalPackages: ["@traceroot-ai/traceroot", "notte-sdk", "playwright-core"],
  // The agent reads skills/<name>/SKILL.md at run time (lib/react-agent/skills.ts): ship them in the standalone server.
  outputFileTracingIncludes: { "/**": ["./skills/**/*"] },
  // Don't write AGENTS.md into the repo on `next dev`.
  agentRules: false,
  devIndicators: false,
  experimental: { agentUpgrade: false },
};

export default config;
