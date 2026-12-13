// Generative UI for the chat: the agent asks for input and the chat renders a form for it.
//
// Same idea as A2UI (https://github.com/a2ui-project/a2ui): the agent sends declarative JSON, never code,
// and the client renders it from a catalog of components it trusts. The shape follows A2UI v1.0
// (a surface with a flat list of components, each with an id and a `component` name), so swapping in
// @a2ui/react later is a mapping, not a rewrite.
//
// The catalog is deliberately closed and small:
// - The model fills in `ask_user` (title, fields). We build the surface from it, so the model can't
//   compose arbitrary layouts, links or buttons.
// - Secret and OTP fields are always masked, and their values never come back to the model.
// - There is no "approve" component. Payment approval cards are drawn by the chat from the approval
//   record itself (payee + amount), and approving is always a human click.
import { z } from "zod";

export const FIELD_KINDS = ["text", "email", "number", "secret", "otp", "choice"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];
export const isSecretKind = (k: FieldKind) => k === "secret" || k === "otp";

/** What the model may ask for. Validated before anything is shown. */
export const askInputSchema = z.object({
  title: z.string().min(1).max(80).describe("Short heading, e.g. 'Log in to ParaBank'."),
  reason: z.string().max(300).describe("One or two sentences: why you need this, in plain words."),
  fields: z
    .array(
      z.object({
        name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/).describe("Key for the answer, e.g. 'username'."),
        label: z.string().min(1).max(80),
        kind: z.enum(FIELD_KINDS).describe("secret = password, otp = one-time code; both are masked and only reach the browser."),
        options: z.array(z.string().min(1).max(80)).max(8).optional().describe("Required for kind=choice."),
        placeholder: z.string().max(80).optional(),
        optional: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(6),
  submitLabel: z.string().max(30).optional(),
});
export type AskInput = z.infer<typeof askInputSchema>;

/** A2UI-shaped surface, built by us from an AskInput or a handoff. */
export type Component =
  | { id: string; component: "Text"; text: string; variant?: "body" | "caption" }
  | { id: string; component: "TextField"; name: string; label: string; kind: Exclude<FieldKind, "choice">; placeholder?: string; required: boolean }
  | { id: string; component: "ChoicePicker"; name: string; label: string; options: string[]; required: boolean }
  | { id: string; component: "LiveViewButton"; label: string };
export type Surface = {
  surfaceId: string;
  title: string;
  components: Component[];
  /** Buttons the human can press. `submit` sends the values; `done` says "I finished it in the live view". */
  actions: Array<{ id: "submit" | "done" | "cancel"; label: string }>;
};

export function askToSurface(surfaceId: string, input: AskInput): Surface {
  const ask = askInputSchema.parse(input);
  const names = new Set<string>();
  const components: Component[] = [{ id: "reason", component: "Text", text: ask.reason }];
  for (const f of ask.fields) {
    if (names.has(f.name)) throw new Error(`Duplicate field name "${f.name}".`);
    names.add(f.name);
    if (f.kind === "choice") {
      if (!f.options?.length) throw new Error(`Field "${f.name}" is a choice but has no options.`);
      components.push({ id: f.name, component: "ChoicePicker", name: f.name, label: f.label, options: f.options, required: !f.optional });
    } else {
      components.push({ id: f.name, component: "TextField", name: f.name, label: f.label, kind: f.kind, placeholder: f.placeholder, required: !f.optional });
    }
  }
  return { surfaceId, title: ask.title, components, actions: [{ id: "submit", label: ask.submitLabel || "Send" }, { id: "cancel", label: "I'd rather not" }] };
}

/** "Please do this yourself in the live view" (CAPTCHA, bot check, anything the agent must not do). */
export function handoffSurface(surfaceId: string, title: string, text: string): Surface {
  return {
    surfaceId,
    title,
    components: [
      { id: "why", component: "Text", text },
      { id: "open", component: "LiveViewButton", label: "Open the live view" },
      { id: "after", component: "Text", variant: "caption", text: "Tap “I'm done” when you've finished. The agent waits and won't touch the page meanwhile." },
    ],
    actions: [{ id: "done", label: "I'm done" }, { id: "cancel", label: "Stop the run" }],
  };
}

export const fieldsOf = (s: Surface) =>
  s.components.filter((c): c is Extract<Component, { name: string }> => c.component === "TextField" || c.component === "ChoicePicker");

/** Check a human's answer against the surface. Returns the cleaned values or a reason. */
export function validateAnswer(s: Surface, values: Record<string, unknown>): { ok: true; values: Record<string, string> } | { ok: false; reason: string } {
  const out: Record<string, string> = {};
  for (const f of fieldsOf(s)) {
    const raw = values[f.name];
    const v = typeof raw === "string" ? raw.trim() : raw === undefined || raw === null ? "" : String(raw);
    if (!v) {
      if (f.required) return { ok: false, reason: `${f.label} is required.` };
      continue;
    }
    if (v.length > 200) return { ok: false, reason: `${f.label} is too long.` };
    if (f.component === "ChoicePicker" && !f.options.includes(v)) return { ok: false, reason: `Pick one of the options for ${f.label}.` };
    if (f.component === "TextField" && f.kind === "otp" && !/^[A-Za-z0-9-]{3,12}$/.test(v)) return { ok: false, reason: `${f.label} doesn't look like a code.` };
    if (f.component === "TextField" && f.kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return { ok: false, reason: `${f.label} isn't an email address.` };
    out[f.name] = v;
  }
  return { ok: true, values: out };
}

export const secretFieldNames = (s: Surface) =>
  fieldsOf(s).filter((f) => f.component === "TextField" && isSecretKind(f.kind)).map((f) => f.name);
