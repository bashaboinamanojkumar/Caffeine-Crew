// traceroot tracing. One root span per chore run; every LLM call and Notte tool call nests under it.
// Without TRACEROOT_API_KEY everything here is a no-op and runs still keep a local step log.
// Docs: https://traceroot.ai/docs · https://docs.notte.cc/integrations/traceroot
import { TraceRoot, observe as trObserve, updateCurrentSpan, updateCurrentTrace, getCurrentTraceId, type ObserveOptions } from "@traceroot-ai/traceroot";
import { registerTelemetry } from "ai";
import { OpenTelemetry } from "@ai-sdk/otel";
import { config } from "./config";
import { redactAllSecrets } from "./react-agent/secrets";

let started = false;
export function initTracing() {
  if (started) return;
  started = true;
  if (!config.traceroot.enabled) return;
  // redact: a second net so a password or one-time code typed in the chat never leaves this process,
  // even if some span recorded it (the chat agent already records only placeholders).
  TraceRoot.initialize({ instrumentModules: {}, redact: (attributes) => redactAllSecrets(attributes) });
  // AI SDK model calls (prompt, tool calls, tokens, cost) become spans too.
  registerTelemetry(new OpenTelemetry({ usage: true }));
}

export { updateCurrentSpan, updateCurrentTrace, getCurrentTraceId };

/** True when spans really export: a key is set and traceroot's tracer provider is the one registered. */
export const tracingActive = () => config.traceroot.enabled && TraceRoot.isTracingActive();

const traceHost = () => process.env.TRACEROOT_HOST_URL ?? "https://app.traceroot.ai";
let projectId = process.env.TRACEROOT_PROJECT_ID;

/**
 * The traceroot UI link for a trace: https://app.traceroot.ai/projects/<project>/traces?traceId=<id>.
 * Without TRACEROOT_PROJECT_ID it asks traceroot for the trace once (the API returns its trace_url),
 * waiting up to waitMs for a just-flushed trace to be ingested. Undefined if it isn't there.
 */
export async function traceUrl(traceId: string, waitMs = 0): Promise<string | undefined> {
  if (projectId) return `${traceHost()}/projects/${projectId}/traces?traceId=${traceId}`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    const t = (await fetchTrace(traceId).catch(() => undefined)) as { trace_url?: string; project_id?: string } | undefined;
    if (t?.project_id) projectId = t.project_id;
    if (t?.trace_url) return t.trace_url;
    if (Date.now() >= deadline) return undefined;
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/** traceroot's observe() when tracing is on, a plain call when it's off. */
export function observe<A extends unknown[], T>(opts: ObserveOptions, fn: (...args: A) => T | Promise<T>, ...args: A): Promise<T> {
  return config.traceroot.enabled ? trObserve(opts, fn, ...args) : Promise.resolve(fn(...args));
}

export async function flushTraces() {
  if (config.traceroot.enabled) await TraceRoot.flush().catch(() => {});
}

/** Pull a finished trace back from traceroot so the agent can read it (see lib/agent/learn.ts). */
export async function fetchTrace(traceId: string): Promise<unknown | undefined> {
  if (!config.traceroot.enabled) return undefined;
  const host = process.env.TRACEROOT_HOST_URL ?? "https://app.traceroot.ai";
  const res = await fetch(`${host}/api/v1/public/traces/${traceId}?fields=full`, {
    headers: { Authorization: `Bearer ${process.env.TRACEROOT_API_KEY}` },
  });
  return res.ok ? res.json() : undefined;
}
