// One message typed into the chat. Stop wins over everything; otherwise it's a note for the running
// agent, or a request that starts a run.
import { read } from "../store";
import { parseApprovalReply } from "../adapters/webhooks";
import { postEvent, requestStop, isStopIntent, activeRuns } from "./chat";
import { startChatRun, type ChatRunDeps } from "./start";
import { taskForText } from "./tasks";
import { addMemory, holdsSecret } from "../memory";

/** "remember that I prefer email approvals" → a fact in memory (lib/memory.ts). */
const REMEMBER = /^(?:please\s+)?remember(?:\s+that)?[:,]?\s+([\s\S]{3,})$/i;

/** Stop every run that is going. Used by the chat and by Photon/email "stop". */
export async function stopAll(by: string): Promise<number> {
  let n = 0;
  for (const r of activeRuns()) if (await requestStop(r.id, by)) n++;
  return n;
}

export async function handleChatText(text: string, by = "web", deps?: ChatRunDeps): Promise<{ reply: string; runId?: string }> {
  const msg = text.trim().slice(0, 2000);
  const active = activeRuns()[0];
  postEvent({ runId: active?.id, role: "user", kind: "text", text: msg });
  const say = (reply: string, runId = active?.id) => {
    postEvent({ runId, role: "system", kind: "status", text: reply });
    return { reply, runId };
  };

  if (isStopIntent(msg)) {
    if (!activeRuns().length) return say("Nothing is running.");
    const out = say("Stopping now. Pending approvals are denied and the browser is closing.");
    await stopAll(by);
    return out;
  }
  // A bare "yes" never approves a payment from the chat box: the Approve button on the card does.
  const reply = parseApprovalReply(msg);
  if (reply && read().approvals.some((a) => a.status === "pending"))
    return say(reply.approve ? "To approve, tap Approve on the payment card. It shows the exact payee and amount." : "To deny, tap Deny on the payment card, or say stop.");
  const fact = REMEMBER.exec(msg)?.[1]?.trim();
  if (fact) {
    if (holdsSecret(fact)) return say("I won't keep passwords, codes or keys in memory. Save logins under the gear icon → Logins.");
    addMemory({ type: "semantic", content: fact.charAt(0).toUpperCase() + fact.slice(1), source: "user", userId: "me" });
    return say(`Remembered under Facts & preferences${active ? ", and passed it to the agent" : ""}. Change it any time: gear icon → Memory.`);
  }
  if (active) return say(active.kind === "chat" ? "Got it, passing that to the agent." : "A run is going. Say stop to end it.");

  const task = taskForText(msg);
  if (!task) return say('I can pay the electric bill, add your card offers (Halcyon Card, our practice card site), or sign you in or register you at the bank (Bay Bank, our practice bank; add "on parabank" for ParaBank). Try "pay my electric bill", "add all my card offers" or "register me".', undefined);
  const started = startChatRun(task.id, deps, task.target);
  if (!started.run) return say(started.reason ?? "Couldn't start.", undefined);
  return { reply: "On it.", runId: started.run.id };
}
