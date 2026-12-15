// What a page says after a payment: confirmed, or a problem to fix.

/** The final page confirms a payment: confirmation wording, and (when known) one of the approved amounts. */
export function pageConfirms(text: string, amounts: number[]): boolean {
  const confirmed =
    /confirmation\s*(#|number|no\.?|code)|transaction\s*id|order\s*(#|number|no\.?)|receipt\s*(#|number|no\.?)|thank(s| you)\b|payment\s*(was\s*)?(complete|completed|successful|succeeded|received|confirmed)|order\s*(complete|completed|confirmed|placed)|you('|’)?re all set|purchase\s*(complete|successful)/i.test(
      text,
    );
  if (!confirmed) return false;
  if (!amounts.length) return true;
  const shown = new Set((text.replace(/,/g, "").match(/\d+\.\d{2}/g) ?? []).map(Number));
  return amounts.some((a) => shown.has(Math.round(a * 100) / 100));
}

/** Lines on a page that read like a form error: "Your card number is incomplete.", "Required", "declined". */
export function pageProblems(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\n+/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (line.length < 4 || line.length > 160) continue;
    if (/\b(required|incomplete|invalid|declined|is not valid|isn't valid|enter (a|an|your)|missing|error|couldn't|could not|failed|expired|try again)\b/i.test(line) && !out.includes(line)) out.push(line);
    if (out.length >= 6) break;
  }
  return out;
}
