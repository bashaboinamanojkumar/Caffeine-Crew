// Pure page checks the loop runs on every observation, before the model sees it.
// A CAPTCHA is handled here and never reaches the model: the human solves it, the agent waits.
import type { PageState } from "./browser";

const CAPTCHA_TEXT =
  /\b(verify (that )?you('| a)re (a )?human|are you a robot|i'?m not a robot|complete the security check|press (and|&) hold|checking (if the site connection is secure|your browser)|prove you('| a)re human|select all (the )?(images|squares)|solve (this|the) (puzzle|captcha)|enter the (characters|text) you see|type the (characters|text) (you see|in the image))\b/i;

/** Is the page a CAPTCHA or bot check? Returns what gave it away, or undefined. */
export function detectCaptcha(p: PageState): string | undefined {
  if (p.category === "captcha") return "the browser flagged this page as a CAPTCHA";
  if (p.captchaMarkers?.length) return `bot check on the page (${p.captchaMarkers.slice(0, 3).join(", ")})`;
  const m = `${p.title}\n${p.text}`.match(CAPTCHA_TEXT);
  return m ? `the page says "${m[0]}"` : undefined;
}

const SITE_ERROR =
  /\b(an internal error has occurred|internal server error|http (status )?5\d\d|50[0234] (internal|bad gateway|service unavailable|gateway time-?out)|service (is )?(temporarily )?unavailable|something went wrong)\b/i;

/** Did the site itself fail (e.g. ParaBank's "An internal error has occurred and has been logged")? */
export function detectSiteError(p: PageState): string | undefined {
  const m = `${p.title}\n${p.text}`.match(SITE_ERROR);
  return m ? m[0] : undefined;
}

export const isPasswordField = (inputType?: string) => inputType?.toLowerCase() === "password";

/** A visible password field usually means "logged out". */
export const looksLoggedOut = (p: PageState) => p.fields.some((f) => isPasswordField(f.inputType));

const OTP_LABEL = /\b(one[- ]time|otp|verification code|security code|2fa|two[- ]factor|authenticat(ion|or) code|sms code|enter (the )?code)\b/i;
/** Does the page ask for a one-time code? */
export const asksForOtp = (p: PageState) => p.fields.some((f) => f.kind === "input" && OTP_LABEL.test(f.label)) || OTP_LABEL.test(p.title);
