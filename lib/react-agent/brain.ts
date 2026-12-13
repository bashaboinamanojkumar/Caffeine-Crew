// The LLM side of the ReAct loop: given the task, what happened so far and the current page
// (text, fields and a screenshot), pick exactly one tool. The loop executes it, not the model.
import { generateText, tool, stepCountIs, type ModelMessage, type LanguageModelUsage } from "ai";
import { model } from "../llm";
import type { PageState } from "./browser";
import { toolSchemas, toolDescriptions, type Brain, type BrainContext, type ToolName } from "./loop";

export const SYSTEM = `You are a careful personal agent that does chores in a real web browser while chatting with its human.
Work in small steps: look at the page, pick ONE tool, then look at the result.
- Targets: use selectors exactly as listed under "Form fields" or "Elements". Never invent selectors.
- Ask, don't guess: credentials, one-time codes and personal choices come from the human through ask_user.
  Passwords use kind "secret", one-time codes kind "otp". You get back placeholders like {{secret:...}}; fill them as is.
  Never type a password or code you made up.
- Wallet: if the task lists Wallet logins or a Wallet card, type them with fill_from_wallet (you name the field, never the value).
- Payments: before clicking Pay/Send/Submit, call request_approval with the exact payee and amount on the page.
  If it isn't approved, don't click; finish with success=false.
- CAPTCHAs and bot checks are handled by the system, which hands them to the human. Never try to solve or get around one.
- If the site shows an error page, try once more (reload or go back to the form). If it fails again, finish with success=false and say what the human saw.
- Use "note" to tell the human, in one short sentence, what you're doing.
- Finish with finish(success, summary). success=true only if the page confirms it.`;

const KEEP_TURNS = 30;
const useScreenshots = () => process.env.REACT_SCREENSHOTS !== "0";

export function describePage(p: PageState | undefined, siteError?: string): string {
  if (!p) return "No page observed yet.";
  return [
    `URL: ${p.url}`,
    `Title: ${p.title}`,
    p.category ? `Page type: ${p.category}` : "",
    siteError ? `WARNING: the page shows a site error: "${siteError}".` : "",
    `Text:\n${p.text}`,
    `Form fields (selector | kind | type | label | value):\n${p.fields.map((f) => `${f.selector} | ${f.kind} | ${f.inputType ?? ""} | ${f.label}${f.value ? ` | ${f.value}` : ""}`).join("\n") || "(none)"}`,
    p.elements?.length ? `Elements:\n${p.elements.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Messages for one decision. Only the latest page and screenshot are sent; older turns are tool calls and results. */
export function buildMessages(ctx: BrainContext, screenshots = useScreenshots()): ModelMessage[] {
  const messages: ModelMessage[] = [
    {
      role: "user",
      content: `Task:\n${ctx.task}${ctx.lessons.length ? `\n\nWhat you remember from earlier runs (how-to lessons, facts and preferences, past runs):\n- ${ctx.lessons.join("\n- ")}` : ""}`,
    },
  ];
  const turns = ctx.turns.slice(-KEEP_TURNS);
  const offset = ctx.turns.length - turns.length;
  turns.forEach((t, i) => {
    const toolCallId = `call_${offset + i}`;
    messages.push({ role: "assistant", content: [{ type: "tool-call", toolCallId, toolName: t.decision.tool, input: t.decision.input }] });
    messages.push({
      role: "tool",
      content: [{ type: "tool-result", toolCallId, toolName: t.decision.tool, output: { type: "json", value: JSON.parse(JSON.stringify(t.result ?? null)) } }],
    });
  });
  const text = [
    `Step ${ctx.step} of ${ctx.maxSteps}. Current page:`,
    describePage(ctx.page, ctx.siteError),
    ctx.notes.length ? `The human just wrote in the chat:\n${ctx.notes.map((n) => `> ${n}`).join("\n")}` : "",
    "Pick the next tool.",
  ]
    .filter(Boolean)
    .join("\n\n");
  const shot = screenshots ? ctx.page?.screenshot : undefined;
  messages.push({
    role: "user",
    content: shot ? [{ type: "text", text }, { type: "image", image: shot.base64, mediaType: shot.mediaType }] : text,
  });
  return messages;
}

/** onUsage gets each call's token counts (the eval uses it to report spend and enforce a budget). */
export function llmBrain(opts: { onUsage?: (u: LanguageModelUsage) => void } = {}): Brain {
  const tools = Object.fromEntries(
    (Object.keys(toolSchemas) as ToolName[]).map((name) => [name, tool({ description: toolDescriptions[name], inputSchema: toolSchemas[name] })]),
  );
  return {
    async decide(ctx) {
      const r = await generateText({
        model: model(),
        system: SYSTEM,
        messages: buildMessages(ctx),
        tools,
        toolChoice: "required",
        stopWhen: stepCountIs(1),
        providerOptions: { openai: { parallelToolCalls: false } },
      });
      opts.onUsage?.(r.usage);
      const call = r.toolCalls[0];
      if (!call) throw new Error("The model didn't pick a tool.");
      return { tool: call.toolName, input: (call.input ?? {}) as Record<string, unknown> };
    },
  };
}
