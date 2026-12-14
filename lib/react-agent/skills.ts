// Skills: task playbooks the agent loads into its system prompt, in the Agent Skills layout
// (skills/<name>/SKILL.md: YAML-ish frontmatter, then a markdown body).
//
// A skill loads when the task mentions one of its `triggers` as a word, or, for a skill that lists
// "purchase", whenever the run pays for a purchase. Skills are read from disk at the start of each run, so an
// edit applies to the next run without a restart. They only add guidance: the trust rules stay in code (loop.ts).
// The Next.js build ships skills/ through outputFileTracingIncludes (next.config.ts); the reads below are
// marked turbopackIgnore so the tracer doesn't pull in the whole project instead.
import fs from "node:fs";
import path from "node:path";

export type Skill = { name: string; description: string; triggers: string[]; body: string };

export const skillsDir = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "skills");

/** Frontmatter: `key: value` lines; a value in [brackets] is a comma-separated list. No nesting. */
export function parseSkill(text: string, fallbackName = ""): Skill {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const meta: Record<string, string> = {};
  for (const line of (m?.[1] ?? "").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const list = (v = "") => v.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  return {
    name: meta.name || fallbackName,
    description: meta.description ?? "",
    triggers: list(meta.triggers),
    body: (m ? m[2] : text).trim(),
  };
}

/** Every skills/<name>/SKILL.md. A missing folder means no skills, not an error. */
export function loadSkills(dir = skillsDir()): Skill[] {
  let names: string[];
  try {
    names = fs.readdirSync(/*turbopackIgnore: true*/ dir).sort();
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    const file = path.join(/*turbopackIgnore: true*/ dir, n, "SKILL.md");
    return fs.existsSync(/*turbopackIgnore: true*/ file) ? [parseSkill(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8"), n)] : [];
  });
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");

/** The skills a task needs: a trigger appears as a whole word, or the run pays for a purchase. */
export function skillsFor(task: string, opts: { purchase?: boolean } = {}, all: Skill[] = loadSkills()): Skill[] {
  return all.filter(
    (s) => (opts.purchase && s.triggers.includes("purchase")) || s.triggers.some((t) => new RegExp(`\\b${escape(t)}\\b`, "i").test(task)),
  );
}
