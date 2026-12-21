#!/usr/bin/env node
// Pick the eval cases affected by changed files, so a run skips the rest. A manual all-cases run (--case "*") stays available.
// Usage: node scripts/eval-select.mjs --files a,b,c | --base <git-ref> [--plan]   (--base uses git diff --name-only <ref>...HEAD)
// Output: selected case names, sorted, one per line (nothing when none). With --plan: selected=, case=, skip=, partial= lines (the eval workflow reads these). Exit: 0 ok, 2 bad args or git/read failure.
// Paths are repository paths: the plugin lives in plugin/ (plugin/skills/, plugin/hooks/, ...), dev scripts in scripts/.
// Unmapped plugin/ or scripts/ files and any plugin/hooks/ path, and changes to the manifests, evals/touches.json, scripts/eval-* or .github/workflows/, select every case, so a wrong map never skips a regression.
// NO_EVAL lists paths no eval case reads (plugin/skills/help/, scripts/validate, evals/README.md, evals/baseline.json): a change there selects nothing.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function fail(msg) {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
}

const argValue = (name) => {
  const i = process.argv.indexOf(name);
  if (i === -1) return undefined;
  const v = process.argv[i + 1];
  if (v === undefined || v.startsWith('-')) fail(`eval-select: ${name} needs a value`);
  return v;
};

let files;
if (argValue('--files') !== undefined) {
  const list = argValue('--files');
  if (list === '') fail('eval-select: --files needs a value');
  files = list.split(',').filter(Boolean);
  if (files.length === 0) fail('eval-select: --files needs at least one path');
} else if (argValue('--base') !== undefined) {
  const ref = argValue('--base');
  if (!/^[A-Za-z0-9][A-Za-z0-9._\/@^~-]*$/.test(ref)) fail(`eval-select: invalid --base ref ${JSON.stringify(ref)}`);
  const r = spawnSync('git', ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', '-z', `${ref}...HEAD`], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) fail((r.stderr ?? '').trim() || `eval-select: git diff ${ref}...HEAD failed`);
  files = r.stdout.split('\0').filter(Boolean);
} else {
  fail('eval-select: usage: --files a,b | --base <ref> [--plan]');
}

let touches;
try {
  touches = JSON.parse(readFileSync(join(root, 'evals', 'touches.json'), 'utf8'));
} catch (e) {
  fail(`eval-select: cannot read evals/touches.json (${e.message})`);
}

if (touches === null || typeof touches !== 'object' || Array.isArray(touches) || Object.keys(touches).length === 0) fail('eval-select: evals/touches.json is empty or not an object');

const cases = Object.keys(touches);
const prefixesOf = (c) => (Array.isArray(touches[c]) ? touches[c] : []);
const picked = new Set();
const all = () => cases.forEach((c) => picked.add(c));
const NO_EVAL = ['plugin/skills/help/', 'scripts/validate', 'evals/README.md', 'evals/baseline.json'];

for (const raw of files) {
  // A quoted name is a path git could not spell plainly; it might be a hooks change, so fail closed.
  if (raw.startsWith('"')) {
    all();
    continue;
  }
  const f = raw.replace(/\\/g, '/');
  if (f.startsWith('plugin/hooks/') || f.startsWith('plugin/.claude-plugin/') || f.startsWith('.claude-plugin/') || f === 'evals/touches.json' || f.startsWith('scripts/eval-') || f.startsWith('.github/workflows/')) {
    all();
    continue;
  }
  const folder = cases.find((c) => f.startsWith(`evals/${c}/`));
  if (folder) {
    picked.add(folder);
    continue;
  }
  const hits = cases.filter((c) => prefixesOf(c).some((p) => f.startsWith(p)));
  if (hits.length) {
    hits.forEach((c) => picked.add(c));
    continue;
  }
  if (NO_EVAL.some((p) => f.startsWith(p))) continue;
  if (f.startsWith('plugin/') || f.startsWith('scripts/')) all();
}

const sel = [...picked].sort();
if (process.argv.includes('--plan')) {
  let mode;
  if (sel.length === 0) mode = ['case=*', 'skip=true', 'partial=false'];
  else if (sel.length === cases.length) mode = ['case=*', 'skip=false', 'partial=false'];
  else if (sel.length === 1) mode = [`case=${sel[0]}`, 'skip=false', 'partial=true'];
  else mode = [`case={${sel.join(',')}}`, 'skip=false', 'partial=true'];
  process.stdout.write([`selected=${sel.join(',')}`, ...mode].map((l) => `${l}\n`).join(''));
} else {
  process.stdout.write(sel.map((c) => `${c}\n`).join(''));
}
