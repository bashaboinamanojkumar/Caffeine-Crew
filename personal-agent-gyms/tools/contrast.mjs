#!/usr/bin/env node
/**
 * Contrast gate. Computes the WCAG ratio for the pairs the product ACTUALLY
 * paints, in every theme, and exits 1 on any pair below its threshold.
 *
 * The arithmetic runs in the interpreter, never in a warm optimised loop: this
 * container has miscompiled fractional arithmetic in a hot loop, and a gate
 * whose output is a number must not be the thing that is wrong.
 */
import { readFileSync } from 'node:fs';

const CSS = new URL('../app/static/app.css', import.meta.url);
const text = readFileSync(CSS, 'utf8');

function block(selector) {
  const start = text.indexOf(selector);
  if (start < 0) throw new Error(`selector not found: ${selector}`);
  const open = text.indexOf('{', start);
  const close = text.indexOf('}', open);
  return text.slice(open + 1, close);
}

function tokens(body) {
  const out = {};
  for (const line of body.split('\n')) {
    const m = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function toRgb(value) {
  const hex = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(hex)) {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  }
  if (/^#[0-9a-f]{3}$/i.test(hex)) {
    return [1, 2, 3].map((i) => parseInt(hex[i] + hex[i], 16));
  }
  const rgb = hex.match(/^rgba?\(([^)]+)\)$/i);
  if (rgb) {
    return rgb[1].split(',').slice(0, 3).map((n) => parseInt(n.trim(), 10));
  }
  throw new Error(`cannot parse colour: ${value}`);
}

function channel(c) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb) {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

function ratio(a, b) {
  const la = luminance(toRgb(a));
  const lb = luminance(toRgb(b));
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

// Every pair a component paints. `min` is 4.5 for normal text and 3 for a
// control edge or a large glyph.
const PAIRS = [
  ['ink', 'plane', 4.5, 'body text'],
  ['ink', 'surface', 4.5, 'body text on a surface panel'],
  ['ink', 'surface-raised', 4.5, 'body text on a card'],
  ['ink-muted', 'plane', 4.5, 'muted text'],
  ['ink-muted', 'surface-raised', 4.5, 'muted text on a card'],
  ['ink-faint', 'plane', 4.5, 'faint text'],
  ['accent', 'plane', 4.5, 'link text'],
  ['accent-ink', 'accent', 4.5, 'primary button label'],
  ['positive', 'positive-wash', 4.5, 'positive badge'],
  ['warning', 'warning-wash', 4.5, 'warning badge'],
  ['danger', 'danger-wash', 4.5, 'danger badge'],
  ['info', 'accent-wash', 4.5, 'info badge'],
  ['ink', 'accent-wash', 4.5, 'callout body'],
  ['ink', 'warning-wash', 4.5, 'warning callout body'],
  ['ink', 'danger-wash', 4.5, 'danger callout body'],
  ['line-strong', 'plane', 3.0, 'control edge'],
  ['accent', 'plane', 3.0, 'focus ring'],
  ['positive', 'plane', 3.0, 'positive edge'],
  ['warning', 'plane', 3.0, 'warning edge'],
  ['danger', 'plane', 3.0, 'danger edge'],
];

const FILLED = [
  ['positive', 'filled button label'],
  ['warning', 'filled button label'],
  ['danger', 'filled button label'],
  ['info', 'filled button label'],
];

const themes = { light: tokens(block(':root {')), dark: tokens(block('[data-theme="dark"]')) };
let failures = 0;

for (const [theme, table] of Object.entries(themes)) {
  for (const [fg, bg, min, label] of PAIRS) {
    if (!table[`--${fg}`] || !table[`--${bg}`]) continue;
    const value = ratio(table[`--${fg}`], table[`--${bg}`]);
    const ok = value >= min;
    if (!ok) failures += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${theme.padEnd(5)} ${label.padEnd(30)} ${value.toFixed(2)}:1 (min ${min})`);
  }
  for (const [bg, label] of FILLED) {
    if (!table[`--${bg}`] || !table['--on-fill']) continue;
    const value = ratio(table['--on-fill'], table[`--${bg}`]);
    const ok = value >= 4.5;
    if (!ok) failures += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${theme.padEnd(5)} ${label.padEnd(30)} ${value.toFixed(2)}:1 (min 4.5)`);
  }
}

console.log(failures === 0 ? 'contrast: PASS' : `contrast: ${failures} pair(s) below threshold`);
process.exit(failures === 0 ? 0 : 1);
