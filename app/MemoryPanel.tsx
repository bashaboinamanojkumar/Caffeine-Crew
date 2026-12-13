"use client";
// What the agent remembers (lib/memory.ts), for the user to read and correct: filter by type, add, edit,
// pin, archive or restore, delete. Each item shows how much of it is left after decay and when the agent
// last used it. Self-contained: mounted as the "Memory" tab of the settings drawer (app/settings/tabs.tsx).
import { useCallback, useEffect, useState } from "react";
import s from "./memory.module.css";

type MemoryType = "episodic" | "semantic" | "procedural";
type Item = {
  id: string;
  type: MemoryType;
  content: string;
  source: string;
  scope?: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  importance: number;
  uses: number;
  pinned?: boolean;
  archived?: boolean;
  relevance: number;
  decay: number;
  halfLifeDays: number;
};
type Filter = "all" | MemoryType | "archived";

const TYPES: { id: MemoryType; title: string; hint: string; example: string }[] = [
  { id: "episodic", title: "Past runs", hint: "What happened. Fades in about a week.", example: "Dec 13: paid Bay Power $42.50; a one-time code was needed." },
  { id: "semantic", title: "Facts & preferences", hint: "Stable things about you. Fades over a month.", example: "My electric bill payee is Bay Power & Light. I prefer email approvals." },
  { id: "procedural", title: "How-to", hint: "Lessons for doing a chore. Fades over three months.", example: "On Bay Bank, Bill Pay is under Transfers; wait for the confirmation number." },
];
const FILTERS: { id: Filter; label: string }[] = [{ id: "all", label: "All" }, ...TYPES.map((t) => ({ id: t.id as Filter, label: t.title })), { id: "archived", label: "Archived" }];

function ago(iso?: string) {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function MemoryPanel() {
  const [items, setItems] = useState<Item[]>();
  const [filter, setFilter] = useState<Filter>("all");
  const [draft, setDraft] = useState<{ type: MemoryType; content: string; pinned: boolean }>();
  const [editing, setEditing] = useState<{ id: string; content: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const r = await fetch("/api/memory");
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return setError(j.error ?? "Couldn't load memory.");
    setItems(j.items);
  }, []);
  useEffect(() => void load(), [load]);

  async function call(method: string, query: string, body?: unknown) {
    setBusy(true);
    setError("");
    const r = await fetch(`/api/memory${query}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) {
      setError(j.error ?? "That didn't work.");
      return false;
    }
    await load();
    return true;
  }

  const add = async () => draft && (await call("POST", "", draft)) && setDraft(undefined);
  const save = async () => editing && (await call("PATCH", `?id=${editing.id}`, { content: editing.content })) && setEditing(undefined);
  const remove = (m: Item) => confirm(`Forget this for good?\n\n"${m.content.slice(0, 120)}"`) && call("DELETE", `?id=${m.id}`);

  const shown = (items ?? []).filter((m) => (filter === "archived" ? m.archived : !m.archived && (filter === "all" || m.type === filter)));
  const count = (f: Filter) => (items ?? []).filter((m) => (f === "archived" ? m.archived : !m.archived && (f === "all" || m.type === f))).length;
  const typeOf = (t: MemoryType) => TYPES.find((x) => x.id === t)!;

  return (
    <div className={s.wrap}>
      <p className={s.intro}>
        Before each run the agent reads its strongest memories of each kind. Memories fade unless used; faded ones move to Archived. Pin one to keep it.
        Never put passwords or codes here: they go under Logins &amp; keys.
      </p>
      <div className={s.filters} role="tablist" aria-label="Memory type">
        {FILTERS.map((f) => (
          <button key={f.id} role="tab" aria-selected={filter === f.id} className={filter === f.id ? s.on : ""} onClick={() => setFilter(f.id)}>
            {f.label} <small>{items ? count(f.id) : ""}</small>
          </button>
        ))}
      </div>
      {error && <p role="alert" className={s.error}>{error}</p>}

      {filter !== "archived" &&
        (draft ? (
          <form className={s.form} onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <label>Kind
              <select value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value as MemoryType })}>
                {TYPES.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
              </select>
            </label>
            <label>What to remember
              <textarea required rows={3} value={draft.content} placeholder={typeOf(draft.type).example} onChange={(e) => setDraft({ ...draft, content: e.target.value })} />
            </label>
            <label className={s.check}><input type="checkbox" checked={draft.pinned} onChange={(e) => setDraft({ ...draft, pinned: e.target.checked })} /> Pin: never fades</label>
            <div className={s.actions}>
              <button type="button" className="ghost" onClick={() => setDraft(undefined)}>Cancel</button>
              <button disabled={busy}>{busy ? "Saving…" : "Remember"}</button>
            </div>
          </form>
        ) : (
          <button className={s.add} onClick={() => setDraft({ type: filter === "all" ? "semantic" : filter, content: "", pinned: false })}>+ Add a memory</button>
        ))}

      {!items ? <p className={s.fine}>Loading…</p> : shown.length === 0 ? (
        <p className={s.empty}>{filter === "archived" ? "Nothing archived." : "Nothing yet. The agent writes past runs and how-to lessons after each run; add facts and preferences yourself."}</p>
      ) : (
        <ul className={s.list}>
          {shown.map((m) => {
            const pct = Math.round(m.decay * 100);
            return (
              <li key={m.id} className={`${s.item} ${m.archived ? s.archived : ""}`}>
                <div className={s.meta}>
                  <span className={`${s.badge} ${s[m.type]}`}>{typeOf(m.type).title}</span>
                  {m.pinned && <span className={s.pin}>pinned</span>}
                  <span className={s.src}>{m.source === "user" ? "you" : `run ${m.source.replace(/^run_/, "").slice(0, 6)}`}{m.scope ? ` · ${m.scope}` : ""}</span>
                </div>
                {editing?.id === m.id ? (
                  <form className={s.edit} onSubmit={(e) => { e.preventDefault(); void save(); }}>
                    <textarea rows={3} value={editing.content} onChange={(e) => setEditing({ ...editing, content: e.target.value })} autoFocus />
                    <div className={s.actions}>
                      <button type="button" className="ghost" onClick={() => setEditing(undefined)}>Cancel</button>
                      <button disabled={busy}>Save</button>
                    </div>
                  </form>
                ) : (
                  <p className={s.content}>{m.content}</p>
                )}
                <div className={s.decay} title={m.pinned ? "Pinned: never fades" : `${pct}% left; halves every ${m.halfLifeDays} days unless used`}>
                  <div className={s.bar} aria-label={`Strength ${pct}%`}><span style={{ width: `${pct}%` }} className={pct < 25 ? s.low : pct < 60 ? s.mid : ""} /></div>
                  <span>{m.pinned ? "pinned" : `${pct}%`}</span>
                </div>
                <div className={s.foot}>
                  <span>Last used {ago(m.lastUsedAt)}{m.uses ? ` · ${m.uses}×` : ""}</span>
                  <span className={s.btns}>
                    {m.archived ? (
                      <button className="link" disabled={busy} onClick={() => call("PATCH", `?id=${m.id}`, { archived: false })}>Restore</button>
                    ) : (
                      <>
                        <button className="link" disabled={busy} onClick={() => setEditing({ id: m.id, content: m.content })}>Edit</button>
                        <button className="link" disabled={busy} onClick={() => call("PATCH", `?id=${m.id}`, { pinned: !m.pinned })}>{m.pinned ? "Unpin" : "Pin"}</button>
                        <button className="link" disabled={busy} onClick={() => call("PATCH", `?id=${m.id}`, { archived: true })}>Archive</button>
                      </>
                    )}
                    <button className="link" disabled={busy} onClick={() => remove(m)}>Delete</button>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
