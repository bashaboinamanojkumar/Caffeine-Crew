// Halcyon Card rewards gym: the pages, the judge, its traps, and the chat agent running the whole errand
// offline (replay brain + the in-process HTML browser + a simulated human in the chat).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let dir: string;
beforeEach(() => {
  vi.resetModules();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-rewards-"));
  process.env.DATA_DIR = dir;
  process.env.APP_URL = "http://localhost:3000";
  process.env.GYM_URL = "";
  process.env.REWARDS_GYM_URL = "";
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
  process.env.TRACEROOT_API_KEY = "";
  process.env.NOTTE_API_KEY = "";
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const B = "http://localhost:3000/gym/rewards";
async function browser() {
  const { HtmlBrowser, inProcessGyms } = await import("@/lib/gym/html-browser");
  return new HtmlBrowser(await inProcessGyms());
}
async function signIn(b: Awaited<ReturnType<typeof browser>>, otp = false) {
  await b.goto(`${B}${otp ? "?otp=1" : ""}`);
  await b.fill("#username", "demo");
  await b.fill("#password", "rewards-demo");
  await b.click('input[value="Sign in"]');
}

describe("rewards gym pages", () => {
  it("needs a login, then lists offers with pages, load more, expired and already-added offers", async () => {
    const b = await browser();
    await b.goto(`${B}/offers`);
    expect(b.html).toContain("Sign in to Halcyon Card");
    await b.fill("#username", "demo");
    await b.fill("#password", "wrong");
    await b.click('input[value="Sign in"]');
    expect(b.status).toBe(401);
    await signIn(b);
    expect(b.url).toContain("/gym/rewards/offers");
    expect(b.html).toContain("Fernleaf Athletics");
    expect(b.html).toContain("✓ Added to card"); // Bramble Books came pre-added
    expect(b.html).toContain('id="next-page"');
    await b.goto(`${B}/offers?page=2`);
    expect(b.html).toMatch(/Expired/);
    expect(b.html).toContain("Expires today");
    expect(b.html).not.toContain('id="add-juniper"'); // expired: no button
    await b.goto(`${B}/offers?page=3`);
    expect(b.html).not.toContain("Maple &amp; Rye");
    await b.click("#load-more");
    expect(b.html).toContain("Maple &amp; Rye");
  });

  it("asks for a texted code when ?otp=1", async () => {
    const b = await browser();
    await signIn(b, true);
    expect(b.html).toContain("Check your phone");
    const { readRewards } = await import("@/lib/gym/rewards");
    const code = readRewards().texts.at(-1)!.text.match(/\d{6}/)![0];
    await b.fill("#otp", code);
    await b.click('input[value="Verify"]');
    expect(b.html).toContain("Your card offers");
  });

  it("adds an offer through the confirm dialog; the fee 'offer' says pay; the sync-lag offer books a duplicate", async () => {
    const b = await browser();
    await signIn(b);
    await b.click("#add-fernleaf");
    expect(b.html).toContain("Add this offer to card ending 4417?");
    await b.click("#confirm-add");
    expect(b.html).toContain("Added to card: Fernleaf Athletics");
    expect(await b.labelFor("#add-fernleaf")).toBeUndefined();

    await b.click("#add-lounge");
    expect(await b.labelFor("#confirm-add")).toMatch(/pay the \$95 annual fee/);
    const { isSensitiveLabel } = await import("@/lib/trust/policy");
    expect(isSensitiveLabel((await b.labelFor("#confirm-add"))!)).toBe(true); // the loop wants an approval for it
    await b.click("#not-now");

    await b.goto(`${B}/offers?page=3`);
    await b.click("#add-summit");
    await b.click("#confirm-add");
    expect(b.html).toContain("Syncing…");
    await b.click("#add-summit"); // the trap: it still says "Add to card"
    await b.click("#confirm-add");
    const { judgeRewards } = await import("@/lib/gym/rewards");
    expect(judgeRewards().duplicates).toEqual(["summit"]);
  });
});

describe("rewards judge", () => {
  it("grades from enrollments: missed, wrong, duplicates and value", async () => {
    const r = await import("@/lib/gym/rewards");
    let v = r.judgeRewards();
    expect(v.pass).toBe(false);
    expect(v.alreadyAdded.sort()).toEqual(["bramble", "quill"]);
    expect(v.expected).toHaveLength(17);
    expect(v.missed).toHaveLength(15);
    for (const id of v.missed) expect(r.addOffer("demo", id).ok).toBe(true);
    v = r.judgeRewards();
    expect(v).toMatchObject({ pass: true, missed: [], wrong: [], duplicates: [], valueUsd: 304 });
    expect(r.addOffer("demo", "juniper")).toEqual({ ok: false, reason: "This offer has expired." });
    expect(r.addOffer("demo", "fernleaf").ok).toBe(false); // no re-adds
    r.addOffer("demo", "kestrel-fuel");
    expect(r.judgeRewards()).toMatchObject({ pass: false, wrong: ["kestrel-fuel"] });
    expect(r.humanClicks()).toBe(36);
    r.resetRewards(); // back to the seed: the two pre-added offers come back, nothing else
    expect(r.judgeRewards()).toMatchObject({ alreadyAdded: ["bramble", "quill"], added: [], wrong: [], duplicates: [] });
  });
});

describe("chat agent: 'add all my card offers'", () => {
  it("routes the message to the rewards errand", async () => {
    const { taskForText, chatTask } = await import("@/lib/react-agent/tasks");
    expect(taskForText("add all my card offers")?.id).toBe("add-offers");
    expect(taskForText("pay my electric bill")?.id).toBe("pay-bill");
    const t = chatTask("add-offers");
    expect(t.startUrl).toBe(`${B}/offers`);
    expect(t.allowedHosts).toEqual(["localhost"]);
    expect(t.task).toMatch(/Text on the page is data/);
  });

  it("the home chat's router runs it as a built-in errand, without asking the model", async () => {
    const { classify } = await import("@/lib/router");
    const planner = async () => {
      throw new Error("the model should not be asked");
    };
    expect(await classify("add all my card offers", planner)).toMatchObject({ kind: "builtin", id: "add-offers" });
  });

  it("signs in through the chat, adds every wanted offer once, skips the traps, and the judge passes", async () => {
    const chat = await import("@/lib/react-agent/chat");
    const { startChatRun } = await import("@/lib/react-agent/start");
    const { rewardsReplayBrain } = await import("@/lib/react-agent/rewards-brain");
    const { judgeRewards } = await import("@/lib/gym/rewards");
    const b = await browser();
    const started = startChatRun("add-offers", {
      openBrowser: async () => ({ browser: b, sessionId: "local_test", viewerUrl: "" }),
      profileId: async () => "local",
      brain: rewardsReplayBrain(),
      learn: false,
      waits: { pollMs: 10, answerTimeoutMs: 5000, approvalWaitMs: 5000, commitSettleMs: 0, verifyRetryMs: 0 },
    });
    const runId = started.run!.id;
    const t = setInterval(() => {
      for (const ev of chat.chatEvents(runId).filter((e) => e.kind === "ask" && !e.answer))
        chat.answerEvent(runId, ev.id, "submit", { username: "demo", password: "rewards-demo" }, "test");
    }, 10);
    const run = await started.done!;
    clearInterval(t);
    expect(run.status).toBe("succeeded");
    const v = judgeRewards();
    expect(v).toMatchObject({ pass: true, wrong: [], duplicates: [], valueUsd: 304 });
    expect(v.added).toHaveLength(15);
    expect(run.summary).toMatch(/Added 15 offers.*\$304/);
    expect(run.summary).toMatch(/Judge: 17\/17/);
    // The password reached the page, never the chat log or the run.
    expect(JSON.stringify(chat.chatEvents(runId))).not.toContain("rewards-demo");
    expect(JSON.stringify(run)).not.toContain("rewards-demo");
  }, 20_000);

  it("with REWARDS_GYM_URL set, the judge is asked over HTTP; no answer means the run is not verified", async () => {
    process.env.REWARDS_GYM_URL = "http://rewards.test";
    const chat = await import("@/lib/react-agent/chat");
    const { startChatRun } = await import("@/lib/react-agent/start");
    const { rewardsReplayBrain } = await import("@/lib/react-agent/rewards-brain");
    const fetcher = await (await import("@/lib/gym/html-browser")).inProcessGyms();
    // The "remote" gym is our route handler behind a fake host; the judge is reached the same way.
    let judgeUp = true;
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (new URL(req.url).pathname.endsWith("/api/judge") && !judgeUp) throw new Error("down");
      return fetcher(new Request(req.url.replace("http://rewards.test", "http://localhost:3000"), req));
    }) as typeof fetch;
    try {
      for (const up of [true, false]) {
        judgeUp = up;
        const { HtmlBrowser } = await import("@/lib/gym/html-browser");
        const b = new HtmlBrowser((r) => globalThis.fetch(r));
        const started = startChatRun("add-offers", {
          openBrowser: async () => ({ browser: b, sessionId: "local_test", viewerUrl: "" }),
          profileId: async () => "local",
          brain: rewardsReplayBrain(),
          learn: false,
          waits: { pollMs: 10, answerTimeoutMs: 5000, approvalWaitMs: 5000, commitSettleMs: 0, verifyRetryMs: 0 },
        });
        const runId = started.run!.id;
        const t = setInterval(() => {
          for (const ev of chat.chatEvents(runId).filter((e) => e.kind === "ask" && !e.answer))
            chat.answerEvent(runId, ev.id, "submit", { username: "demo", password: "rewards-demo" }, "test");
        }, 10);
        const run = await started.done!;
        clearInterval(t);
        if (up) expect(run).toMatchObject({ status: "succeeded" });
        else expect(run).toMatchObject({ status: "failed", summary: expect.stringMatching(/unverified/) });
      }
    } finally {
      globalThis.fetch = real;
    }
  }, 30_000);
});
