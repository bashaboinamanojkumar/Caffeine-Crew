"use client";
// Gear icon (top bar) + settings drawer. The drawer is a shell of tabs (app/settings/tabs.tsx): logins in the
// user's Notte vault grouped by purpose, approval and email channels, model and API keys, and memory
// (app/MemoryPanel.tsx). Secrets are write-only everywhere: the UI shows that one is set, never its value.
import { useEffect, useState } from "react";
import s from "./settings/settings.module.css";
import { ICONS } from "./settings/icons";
import { SETTINGS_TABS } from "./settings/tabs";

export { openSettings } from "./settings/tabs";

export function SettingsButton() {
  const [open, setOpen] = useState<string | false>(false);
  useEffect(() => {
    const onOpen = (e: Event) => setOpen((e as CustomEvent<string | undefined>).detail ?? SETTINGS_TABS[0].id);
    window.addEventListener("settings:open", onOpen);
    return () => window.removeEventListener("settings:open", onOpen);
  }, []);
  return <>
    <button className={s.gear} aria-label="Settings: logins, keys and memory" title="Settings" onClick={() => setOpen(SETTINGS_TABS[0].id)}>{ICONS.gear}</button>
    {open && <SettingsDrawer initialTab={open} onClose={() => setOpen(false)} />}
  </>;
}

function SettingsDrawer({ initialTab, onClose }: { initialTab: string; onClose: () => void }) {
  const [tab, setTab] = useState(SETTINGS_TABS.some((t) => t.id === initialTab) ? initialTab : SETTINGS_TABS[0].id);
  useEffect(() => setTab((t) => (SETTINGS_TABS.some((x) => x.id === initialTab) ? initialTab : t)), [initialTab]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const active = SETTINGS_TABS.find((t) => t.id === tab) ?? SETTINGS_TABS[0];

  return (
    <div className={s.backdrop} onClick={onClose}>
      <div className={s.panel} role="dialog" aria-modal="true" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
        <div className={s.top}>
          <div className={s.head}>
            <span className={s.headIcon}>{ICONS.gear}</span>
            <div><h2>Settings</h2><p>{active.blurb ?? "Logins, approvals, keys and memory."}</p></div>
            <button className={s.close} aria-label="Close settings" onClick={onClose}>×</button>
          </div>
          <div className={s.tabs} role="tablist" aria-label="Settings sections">
            {SETTINGS_TABS.map((t) => (
              <button key={t.id} role="tab" id={`settings-tab-${t.id}`} aria-selected={t.id === active.id} aria-controls="settings-tabpanel"
                className={t.id === active.id ? `${s.tab} ${s.tabOn}` : s.tab} onClick={() => setTab(t.id)}>
                {t.icon}<span>{t.title}</span>
              </button>
            ))}
          </div>
        </div>
        <div id="settings-tabpanel" role="tabpanel" aria-labelledby={`settings-tab-${active.id}`} className={s.body}>
          <active.Panel key={active.id} />
        </div>
      </div>
    </div>
  );
}
