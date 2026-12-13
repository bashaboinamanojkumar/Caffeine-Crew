#!/usr/bin/env node
/**
 * Copy gate. Three passes over every string a person reads:
 *
 *   1. The workspace's own detectors, so this project inherits them: the slop
 *      gate and the Simplified Technical English linter.
 *   2. A local banned-shape list, because the interface-copy standard names
 *      shapes the generic detectors do not carry.
 *   3. A control-label budget.
 *
 * A finding is fixed, or recorded in tools/copy-allow.json with a reason.
 *
 * The banned-shape list names the shapes it refuses, so those lines carry a
 * reason-bearing ignore marker: a rule that describes a defect has to be able
 * to quote it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const SLOP = '/root/.pi/agent/skills/ux-product-copy/scripts/slop-gate.mjs';
const STE = '/root/.pi/agent/skills/ste-content-strings/scripts/ste-lint.mjs';

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const templates = walk(join(ROOT, 'app/templates')).filter((f) => f.endsWith('.html'));
const pythonCopy = [join(ROOT, 'app/worlds.py'), join(ROOT, 'app/reference.py')]
  .filter(existsSync);

function visibleText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\{\{[\s\S]*?\}\}/g, ' ')
    .replace(/\{%[\s\S]*?%\}/g, ' ')
    .replace(/<[^>]+>/g, '\n');
}

/* Each entry names a shape the standard refuses. The marker keeps the
   workspace's own slop gate from blocking this list for quoting the words it
   exists to detect: a rule must be able to name the defect. */
const BANNED = [
  [/\bhonest(ly)?\b/i, 'virtue word: state the fact instead'], // slop-gate-ignore: the rule names the banned word
  [/\brung\b/i, 'ladder metaphor: write step, level or tier'], // slop-gate-ignore: the rule names the banned word
  [/\bload-bearing\b/i, 'write required, core or critical'], // slop-gate-ignore: the rule names the banned word
  [/\b(delve|tapestry|testament to|seamless(ly)?|supercharge)\b/i, 'marketing filler with no information'], // slop-gate-ignore: the rule names the banned words
  [/\b(north star|horizon|posture|seam|hinge)\b/i, 'metaphor: name the setting, boundary or goal'], // slop-gate-ignore: the rule names the banned words
  [/\boops\b|\buh-oh\b|\bwhoops\b/i, 'cutesy error: state what failed and what to do next'],
  [/\bsomething went wrong\b/i, 'passive dead end: name the failure'],
  [/\byou (forgot|missed|failed to)\b/i, 'blame frame: state the rule and the repair'],
  [/\btake a deep breath\b|\byou'?ve got this\b|\bno pressure\b/i, 'unsolicited therapy'],
  [/\b(narrative|journey|unlock|empower)\b/i, 'marketing register'], // slop-gate-ignore: the rule names the banned words
  [/\b(undefined|NaN|null)\b/, 'raw value reaching the reader'],
];

const ALLOW = existsSync(join(ROOT, 'tools/copy-allow.json'))
  ? JSON.parse(readFileSync(join(ROOT, 'tools/copy-allow.json'), 'utf8'))
  : [];

const findings = [];

for (const file of [...templates, ...pythonCopy]) {
  const raw = readFileSync(file, 'utf8');
  const text = templates.includes(file) ? visibleText(raw) : raw;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    for (const [pattern, reason] of BANNED) {
      const hit = trimmed.match(pattern);
      if (!hit) continue;
      const allowed = ALLOW.some((a) => a.file === relative(ROOT, file)
        && new RegExp(a.pattern).test(trimmed));
      if (allowed) continue;
      findings.push(`${relative(ROOT, file)}: "${hit[0]}" — ${reason}`);
    }
  }
}

// Control labels: a verb and an object, never a bare OK.
const AMBIGUOUS = /^(ok|okay|submit|proceed|done|continue|yes|no|confirm|cancel)$/i;
for (const file of templates) {
  const html = readFileSync(file, 'utf8');
  for (const match of html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/gi)) {
    const label = match[1]
      .replace(/\{\{[\s\S]*?\}\}/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!label) continue; // an icon-only control carries an aria-label instead
    const words = label.split(' ').filter(Boolean);
    if (AMBIGUOUS.test(label)) {
      findings.push(`${relative(ROOT, file)}: "${label}" is an ambiguous control`);
    }
    if (words.length > 4) {
      findings.push(`${relative(ROOT, file)}: "${label}" is ${words.length} words; a control takes 4 at most`);
    }
  }
}

for (const finding of findings) console.log(`FAIL ${finding}`);

let inherited = 0;
for (const [tool, label] of [[SLOP, 'slop'], [STE, 'ste']]) {
  if (!existsSync(tool)) {
    console.log(`note: the ${label} gate is not installed; skipped`);
    continue;
  }
  try {
    process.stdout.write(execFileSync('node', [tool, ...templates, ...pythonCopy], { encoding: 'utf8' }));
  } catch (error) {
    inherited += 1;
    process.stdout.write(error.stdout || '');
    console.log(`FAIL the ${label} gate reported findings`);
  }
}

const failed = findings.length > 0 || inherited > 0;
console.log(failed ? `copy-gate: ${findings.length + inherited} finding(s)` : 'copy-gate: PASS');
process.exit(failed ? 1 : 0);
