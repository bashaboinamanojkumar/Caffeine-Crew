import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/health/route";
import { proxy } from "@/proxy";

const { version } = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));

describe("GET /api/health", () => {
  it("returns ok and the package.json version", async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version });
  });
});

describe("proxy with APP_TOKEN set", () => {
  beforeEach(() => vi.stubEnv("APP_TOKEN", "t0ken"));
  afterEach(() => vi.unstubAllEnvs());
  const get = (p: string) => proxy(new NextRequest(`http://localhost:3000${p}`));

  it("lets /api/health through without a token", () => expect(get("/api/health").status).toBe(200));
  it("still blocks other API routes", () => expect(get("/api/state").status).toBe(401));
  it("only opens the exact path", () => expect(get("/api/health/x").status).toBe(401));
});
