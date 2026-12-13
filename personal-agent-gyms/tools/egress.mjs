#!/usr/bin/env node
/**
 * Egress gate. Looks for outbound CALL SITES in the runtime application, not for
 * URL strings, and refuses any that is not same-origin.
 *
 * A first version of an egress gate elsewhere in this workspace flagged 645
 * "origins" that were all attribution comments and test fixtures, and a gate
 * that cries wolf spends the trust a real finding needs. So this one matches
 * call syntax, strips comments first, and prints what it skipped.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const APP = join(ROOT, 'app');

// Runtime code only. `tools/` and `tests/` are build-time and are excluded by
// name so the exclusion is visible rather than silent.
function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const CALL_SITES = [
  [/fetch\s*\(/, 'fetch()'],
  [/new\s+XMLHttpRequest|XMLHttpRequest\s*\(/, 'XMLHttpRequest'],
  [/new\s+WebSocket|WebSocket\s*\(/, 'WebSocket'],
  [/new\s+EventSource|EventSource\s*\(/, 'EventSource'],
  [/^\s*import\s*\(/m, 'dynamic import()'],
  [/urllib\.request\.urlopen|httpx\.(get|post|Client)|requests\.(get|post)/, 'python http client'],
  [/<script[^>]+src=["']https?:/i, '<script src> is remote'],
  [/<link[^>]+href=["']https?:/i, '<link href> is remote'],
  [/<img[^>]+src=["']https?:/i, '<img src> is remote'],
  [/@import\s+(?:url\()?["']?https?:/i, 'CSS @import is remote'],
  [/url\(\s*["']?https?:/i, 'CSS url() is remote'],
];

const ALLOW = [
  {
    file: 'app/main.py',
    pattern: /LLM_ORIGIN/,
    reason: 'This names the allow-list entry for connect-src; it is policy, not a call.',
  },
];

function stripComments(text, file) {
  if (file.endsWith('.py')) {
    return text.replace(/"""[\s\S]*?"""/g, ' ').replace(/#[^\n]*/g, ' ');
  }
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

const findings = [];
let skipped = 0;

for (const file of walk(APP)) {
  if (!/\.(py|js|html|css)$/.test(file)) continue;
  const text = stripComments(readFileSync(file, 'utf8'), file);
  // Line by line: an allow-list entry excuses only a match on a line that itself carries the allowed
  // pattern. (It used to excuse the whole file, so any call site in app/main.py passed.)
  const lines = text.split('\n');
  for (const [pattern, label] of CALL_SITES) {
    lines.forEach((line, i) => {
      if (!pattern.test(line)) return;
      if (ALLOW.some((a) => file.endsWith(a.file) && a.pattern.test(line))) {
        skipped += 1;
        return;
      }
      findings.push(`${relative(ROOT, file)}:${i + 1}: outbound call site (${label})`);
    });
  }
}

for (const finding of findings) console.log(`FAIL ${finding}`);
if (skipped) console.log(`note: ${skipped} allow-listed match(es) skipped, each with a reason`);
console.log(findings.length === 0 ? 'egress: PASS — no outbound call site in the runtime app'
                                  : `egress: ${findings.length} finding(s)`);
process.exit(findings.length === 0 ? 0 : 1);
