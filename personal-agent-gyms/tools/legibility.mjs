#!/usr/bin/env node
/**
 * Legibility gate. Refuses a type size below 11px, a control shorter than 44px,
 * a checkbox below 20px, and a body size below 15px.
 *
 * A size below 11px is a legibility defect, not a style preference: the reader
 * with the oldest eyes in the room is the one who has to read it.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const FLOOR = 11;
const findings = [];

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

// 1) Raw pixel font sizes anywhere in the front end.
const frontEnd = walk(join(ROOT, 'app'));
const rawSize = /font-size\s*:\s*(\d+(?:\.\d+)?)px/gi;
for (const file of frontEnd) {
  if (!/\.(css|html|js)$/.test(file)) continue;
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(rawSize)) {
    const value = Number(match[1]);
    if (value < FLOOR) {
      findings.push(`${file.replace(ROOT, '')}: font-size:${value}px is below the ${FLOOR}px floor`);
    }
  }
}

// 2) The declared scale and the control metrics.
const css = readFileSync(join(ROOT, 'app/static/app.css'), 'utf8');
const token = (name) => {
  const m = css.match(new RegExp(`--${name}\\s*:\\s*([^;]+);`));
  return m ? m[1].trim() : null;
};
const scale = {
  '--text-2xs': `>= ${FLOOR}px`,
  '--text-xs': `>= ${FLOOR}px`,
};
for (const [name, rule] of Object.entries(scale)) {
  const value = token(name.slice(2));
  const px = value && value.match(/^(\d+)px$/);
  if (!px || Number(px[1]) < FLOOR) {
    findings.push(`--${name.slice(2)} is ${value}; it must be ${rule}`);
  }
}

const metrics = [
  ['control-h', 44, 'a control target'],
  ['checkbox', 20, 'a checkbox'],
  ['target-min', 44, 'the small-control target'],
];
for (const [name, min, label] of metrics) {
  const px = (token(name) || '').match(/^(\d+)px$/);
  if (!px || Number(px[1]) < min) {
    findings.push(`--${name} is ${token(name)}; ${label} needs >= ${min}px`);
  }
}

// 3) Body text size.
const bodyRule = css.match(/body\s*\{[^}]*font:\s*var\(--text-md\)/s);
if (!bodyRule) {
  findings.push('body does not use --text-md');
} else {
  const px = (token('text-md') || '').match(/^(\d+)px$/);
  if (!px || Number(px[1]) < 15) findings.push(`--text-md is ${token('text-md')}; body needs >= 15px`);
}

for (const finding of findings) console.log(`FAIL ${finding}`);
console.log(findings.length === 0 ? 'legibility: PASS' : `legibility: ${findings.length} finding(s)`);
process.exit(findings.length === 0 ? 0 : 1);
