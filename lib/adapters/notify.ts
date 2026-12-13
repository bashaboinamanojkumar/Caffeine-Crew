// Fan-out for agent updates: Photon (primary), email (Primitive), and the terminal.
import { sendPhoton } from "./photon";
import { sendEmail } from "./primitive";
import { read } from "../store";

/**
 * A run that belongs to a conversation reports there (lib/conversations.ts relays its chat events to the
 * channel the human used), so this sends nothing for it. Runs without one (the CLI, the classic runner)
 * fan out to Photon and email as before.
 */
export async function notify(text: string, opts: { runId?: string } = {}): Promise<void> {
  if (opts.runId && read().runs.find((r) => r.id === opts.runId)?.conversationId) return;
  await Promise.allSettled([sendPhoton(text), sendEmail(text.split(/[.:?\n]/)[0].slice(0, 80), text)]);
}
