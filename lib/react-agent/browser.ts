// What the ReAct loop needs from a browser. lib/react-agent/notte-browser.ts implements it over a
// Notte session; tests use a fake ParaBank (tests/fixtures/fake-parabank.ts).

export type Field = {
  /** CSS selector (or Notte id) the agent uses as a target. */
  selector: string;
  kind: "input" | "select" | "button";
  /** HTML input type, e.g. "password", "text". */
  inputType?: string;
  label: string;
  /** Current value. Always "" for password inputs. */
  value: string;
};

export type PageState = {
  url: string;
  title: string;
  /** Readable page text (markdown-ish), truncated. */
  text: string;
  fields: Field[];
  /** Extra Notte interaction elements, "B1 | button | Log In". */
  elements?: string[];
  /** Notte's page category ("auth", "form", "captcha", ...), when known. */
  category?: string;
  /** A dialog or layer (visible or not) lies over the whole page: clicks on what's behind it don't land. */
  overlay?: { text: string; buttons: string[] };
  /** Signs of a bot check found in the DOM (reCAPTCHA/hCaptcha/Turnstile frames, challenge forms). */
  captchaMarkers?: string[];
  /** PNG/JPEG screenshot, base64, for vision models. Optional: the loop works without it. */
  screenshot?: { base64: string; mediaType: string };
};

export type ActionResult = { success: boolean; message?: string };

export interface Browser {
  observe(): Promise<PageState>;
  goto(url: string): Promise<ActionResult>;
  fill(target: string, value: string): Promise<ActionResult>;
  select(target: string, option: string): Promise<ActionResult>;
  click(target: string): Promise<ActionResult>;
  /** Press one key on the page ("Escape", "Tab"...). */
  pressKey?(key: string): Promise<ActionResult>;
  /** Visible label of the element a click would hit. undefined = no such element. */
  labelFor(target: string): Promise<string | undefined>;
  /** HTML input type of a target ("password", "text"...). undefined = unknown. */
  inputTypeFor(target: string): Promise<string | undefined>;
  /** Visible text plus every form value: used to check payee and amount against the page. */
  pageText(): Promise<string>;
  /** Save the browser's login (cookies) to the user's profile, so the next run is signed in. */
  saveLogin?(): Promise<void>;
  close(): Promise<void>;
}
