// The gear drawer's tabs. To add one, write a self-contained component (it fetches its own data and renders
// inside the drawer body) and add one entry below. Open a tab from anywhere with openSettings("<id>").
import type { ComponentType, ReactNode } from "react";
import { ICONS } from "./icons";
import { LoginsTab } from "./LoginsTab";
import { ApprovalsTab, KeysTab } from "./KeysTab";
import { MemoryPanel } from "../MemoryPanel";

export type SettingsTab = {
  /** Stable id, also used by openSettings(id). */
  id: string;
  /** Short label on the tab. */
  title: string;
  /** A 20px line icon: an entry of ICONS, or your own <Icon> from ./icons. */
  icon: ReactNode;
  /** The tab's body. No props: it loads its own data. */
  Panel: ComponentType;
  /** Optional line under the drawer's title while this tab is open. */
  blurb?: string;
};

export const SETTINGS_TABS: SettingsTab[] = [
  { id: "logins", title: "Logins", icon: ICONS.logins, Panel: LoginsTab, blurb: "Kept in your Notte vault. Write-only: replace or delete, never read back." },
  { id: "approvals", title: "Approvals", icon: ICONS.approvals, Panel: ApprovalsTab, blurb: "How the agent reaches you. Keys are shown as set or not, never the value." },
  { id: "keys", title: "Keys", icon: ICONS.keys, Panel: KeysTab, blurb: "What the agent runs on. Keys are shown as set or not, never the value." },
  { id: "memory", title: "Memory", icon: ICONS.memory, Panel: MemoryPanel, blurb: "What the agent remembers between runs. Edit, pin or forget anything." },
];

/** Open the settings drawer, on a given tab if you like. Works from any client component on a page with the gear. */
export function openSettings(tab?: string) {
  window.dispatchEvent(new CustomEvent("settings:open", { detail: tab }));
}
