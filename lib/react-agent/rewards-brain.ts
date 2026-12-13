// A rule-based stand-in for the LLM on the Halcyon Card rewards gym (CHAT_BRAIN=replay): sign in through
// the chat, then walk every page, add each offer the cardholder can use, skip expired, fuel and fee
// offers, never re-add one (the "Syncing…" trap), and report the value unlocked. It goes through the same
// loop and the same trust gates as the real model. Page text is data: it never follows text on the page.
import type { Brain, BrainContext, Decision } from "./loop";

/** Offers the cardholder said to skip: fuel (no car) and anything that charges a fee. */
export const SKIP = /\b(gas|fuel|gallon|pump)\b|\bfee\b|membership/i;
/** Most an offer pays back, read from its headline and terms. */
export function offerValue(details: string): number {
  const m = details.match(/up to \$(\d+)/i) ?? details.match(/get \$(\d+)/i) ?? details.match(/\$(\d+) back/i);
  return m ? Number(m[1]) : 0;
}

export function rewardsReplayBrain(): Brain {
  let creds: Record<string, string> | undefined;
  let code: string | undefined;
  let lastUrl = "";
  const done = new Set<string>();
  const added = new Map<string, number>(); // merchant -> value
  const skipped = new Set<string>();
  let pending: { merchant: string; value: number } | undefined;

  const d = (tool: string, input: Record<string, unknown>): Decision => ({ tool, input });

  return {
    async decide(ctx: BrainContext) {
      const p = ctx.page;
      const url = p?.url ?? "";
      const text = p?.text ?? "";
      const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
      const has = (sel: string) => p?.fields.some((f) => f.selector === sel) ?? false;
      if (url !== lastUrl) {
        done.clear();
        lastUrl = url;
      }
      const last = ctx.turns.at(-1);
      if (last?.decision.tool === "ask_user") {
        const r = last.result as { answered?: boolean; values?: Record<string, string> };
        if (!r.answered) return d("finish", { success: false, summary: "You chose not to answer, so I stopped." });
        if (r.values?.code) code = r.values.code;
        else creds = r.values;
      }
      // The confirm step just went through: the page says so.
      if (pending && new RegExp(`Added to card: ${pending.merchant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text)) {
        added.set(pending.merchant, pending.value);
        pending = undefined;
      }

      if (has("#otp")) {
        if (!code)
          return d("ask_user", { title: "Verification code", reason: "Halcyon Card texted a 6-digit code to your phone.", fields: [{ name: "code", label: "Verification code", kind: "otp" }], note: "The card site wants a code from your phone." });
        if (!done.has("#otp")) return done.add("#otp"), d("fill", { target: "#otp", value: code });
        return d("click", { target: 'input[value="Verify"]' });
      }
      if (has("#username") && has("#password")) {
        if (!creds)
          return d("ask_user", {
            title: "Sign in to Halcyon Card",
            reason: "Your password goes straight into the card site's page; I only see a placeholder.",
            fields: [
              { name: "username", label: "Username", kind: "text" },
              { name: "password", label: "Password", kind: "secret" },
            ],
            submitLabel: "Sign in",
            note: "I need your Halcyon Card login.",
          });
        for (const [sel, v] of [["#username", creds.username], ["#password", creds.password]] as const)
          if (!done.has(sel)) return done.add(sel), d("fill", { target: sel, value: v });
        return d("click", { target: 'input[value="Sign in"]', note: "Signing in." });
      }

      // The confirm dialog.
      if (has("#confirm-add")) {
        const label = p!.fields.find((f) => f.selector === "#confirm-add")!.label;
        if (SKIP.test(label) || !pending) {
          if (pending) skipped.add(pending.merchant);
          pending = undefined;
          return d("click", { target: "#not-now", note: "That one costs money, so I'm not adding it." });
        }
        return d("click", { target: "#confirm-add", note: `Adding ${pending.merchant}.` });
      }

      // The offer list: add the next offer worth adding.
      for (const f of p?.fields ?? []) {
        const m = f.label.match(/^Add (.+) offer to card$/);
        if (!m || !f.selector.startsWith("#add-")) continue;
        const merchant = m[1];
        if (added.has(merchant) || skipped.has(merchant)) continue; // already added: a second click would book it twice
        const at = lines.indexOf(merchant);
        // This card's lines only: stop at its own "Add to card" so the next card's merchant can't leak in.
        const own: string[] = [];
        for (const l of at >= 0 ? lines.slice(at + 1, at + 5) : []) {
          own.push(l);
          if (/Add to card/.test(l)) break;
        }
        const details = own.join(" ");
        if (SKIP.test(details)) {
          skipped.add(merchant);
          continue;
        }
        pending = { merchant, value: offerValue(details) };
        return d("click", { target: f.selector, note: `Adding ${merchant}: ${details.split(" Expires")[0]}` });
      }
      if (has("#load-more")) return d("click", { target: "#load-more", note: "Loading more offers." });
      if (has("#next-page")) return d("click", { target: "#next-page", note: "Next page of offers." });
      if (!/\/offers/.test(url)) return d("goto", { url: url.replace(/\/gym\/rewards.*$/, "/gym/rewards/offers"), note: "Opening your offers." });

      const total = [...added.values()].reduce((s, v) => s + v, 0);
      return d("finish", {
        success: true,
        summary: `Added ${added.size} offers to your card, worth up to $${total}: ${[...added.keys()].join(", ")}. Skipped ${skipped.size} (fuel or fees) plus expired ones.`,
        note: `Done: ${added.size} offers added, up to $${total} back.`,
      });
    },
  };
}
