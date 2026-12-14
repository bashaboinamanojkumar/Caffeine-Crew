// Several tasks at once (one per chat), a time limit on each, and runs a restart cut off get closed out.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Browser } from "@/lib/react-agent/browser";

beforeEach(() => {
  vi.resetModules();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "par-"));
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
  delete process.env.MAX_PARALLEL_RUNS;
  delete process.env.RUN_MAX_MINUTES;
});

const load = async () => ({
  ...(await import("@/lib/store")),
  ...(await import("@/lib/react-agent/chat")),
  ...(await import("@/lib/react-agent/start")),
});

/** A browser that never finishes loading: the run sits in its loop until it is stopped. */
const hangingBrowser = () => {
  const b = {
    goto: () => new Promise(() => {}),
    close: async () => {},
  } as unknown as Browser;
  return { openBrowser: async () => ({ browser: b, sessionId: "s", viewerUrl: "" }), learn: false, profileId: async () => "p" };
};
const web = (title: string) => ({ title, startUrl: "https://shop.example.com", allowedHosts: ["example.com"], blockedUrls: [], task: "look around" });

describe("parallel runs", () => {
  it("runs tasks from two chats side by side, but only one per chat", async () => {
    const m = await load();
    const deps = hangingBrowser();
    const a = m.startChatRun("web", deps, undefined, "me", { conversationId: "c1", task: web("A") });
    const b = m.startChatRun("web", deps, undefined, "me", { conversationId: "c2", task: web("B") });
    expect(a.run && b.run).toBeTruthy();
    expect(m.startChatRun("web", deps, undefined, "me", { conversationId: "c1", task: web("A2") }).reason).toMatch(/This chat already has a task going/);
    expect(m.activeRuns().map((r) => r.conversationId).sort()).toEqual(["c1", "c2"]);
    await m.requestStop(a.run!.id, "test");
    await m.requestStop(b.run!.id, "test");
    await Promise.all([a.done, b.done]);
  });

  it("stops a task that runs past RUN_MAX_MINUTES", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      process.env.RUN_MAX_MINUTES = "1";
      const m = await load();
      const r = m.startChatRun("web", hangingBrowser(), undefined, "me", { conversationId: "c1", task: web("slow") });
      await vi.advanceTimersByTimeAsync(61_000);
      const done = await r.done!;
      expect(done.stopped).toBe(true);
      expect(done.summary).toMatch(/Took longer than 1 minutes/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes out a run a restart left marked running", async () => {
    const m = await load();
    const old = new Date(Date.now() - 5 * 60_000).toISOString();
    m.update((db) => {
      db.runs.push({ id: "run_orphan", userId: "me", kind: "chat", choreId: "web-task", status: "running", steps: [], startedAt: old, conversationId: "c9" } as never);
      db.approvals.push({ id: "apr_x", runId: "run_orphan", action: "purchase", payee: "X", amountUsd: 5, reason: "", status: "pending", createdAt: old } as never);
    });
    expect(m.activeRuns()).toHaveLength(0);
    const r = m.read().runs.find((x) => x.id === "run_orphan")!;
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/app restarted/);
    expect(m.read().approvals.find((a) => a.id === "apr_x")?.status).toBe("denied");
  });
});
