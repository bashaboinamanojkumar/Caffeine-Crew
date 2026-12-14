// Step notes fold into one group per stretch of a run; everything else stays a message of its own.
import { describe, expect, it } from "vitest";
import { foldSteps, isStepNote } from "@/lib/chat-steps";
import type { ChatEvent } from "@/lib/store";

const ev = (id: string, p: Partial<ChatEvent>): ChatEvent => ({ id, at: "", role: "agent", kind: "text", text: id, ...p });

describe("foldSteps", () => {
  it("groups a run's consecutive step notes and keeps the rest", () => {
    const items = foldSteps([
      ev("u1", { role: "user" }),
      ev("s0", { kind: "status", runId: "r1", text: "Browser is up." }),
      ev("n1", { runId: "r1" }),
      ev("n2", { runId: "r1" }),
      ev("ask", { kind: "ask", runId: "r1" }),
      ev("n3", { runId: "r1" }),
      ev("p1", { runId: "r1", purchaseId: "pur1" }),
      ev("m1", { runId: "r2" }),
    ]);
    expect(items.map((i) => (i.kind === "steps" ? `[${i.events.map((e) => e.id).join(",")}]` : i.ev.id))).toEqual(["u1", "s0", "[n1,n2]", "ask", "[n3]", "p1", "[m1]"]);
  });

  it("only the agent's run notes count as steps", () => {
    expect(isStepNote(ev("a", { runId: "r" }))).toBe(true);
    expect(isStepNote(ev("b", {}))).toBe(false);
    expect(isStepNote(ev("c", { runId: "r", role: "user" }))).toBe(false);
    expect(isStepNote(ev("d", { runId: "r", kind: "status" }))).toBe(false);
    expect(isStepNote(ev("e", { runId: "r", purchaseId: "p" }))).toBe(false);
  });
});
