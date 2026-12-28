#!/usr/bin/env node
// PreToolUse hook for Edit/Write/NotebookEdit: denies project edits from the main session while orchestration is on,
// except small direct edits: per user request, the main session may Edit/Write at most ORCH_SMALL_FILES files (default 2)
// with at most ORCH_SMALL_LINES changed lines in total (default 30). The budget is kept in the private state dir and reset by
// the UserPromptSubmit hook (long-session.mjs). Not in team or autopilot mode; NotebookEdit never counts as small. ORCH_SMALL_EDIT=off: always deny.
// docs/prd/ at the top of the project, or of a git repo inside it (session opened in a parent folder), is always allowed.
// Fails open on malformed input or hook errors (prints nothing, exits 0). Default mode is "on": no on/off info, or an unreadable transcript, means edits are denied
// unless they fit the small-edit budget; when the budget cannot be tracked (no session id, no state dir, size unknown) the edit is denied.
// Counts consecutive main-session denials per session in the private state dir (lib stateDir); from the 3rd on, the deny reason tells the model to stop retrying. An allowed main-session call resets the count.
import fs from 'fs';
import { execFileSync } from 'child_process';
import path from 'path';
import { currentMode, makeDbg, posInt, readStdin, sanitizeSid, smallEditFile, stateDir, writeAtomic } from './lib.mjs';

const dbg = makeDbg('guard-edit');

readStdin((raw) => {
  try {
    const input = JSON.parse(raw);
    const verdict = decide(input);
    if (verdict.deny) {
      const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
      const streak = bumpDenyStreak(input);
      let reason = `orchestrator: the main session must not edit ${target} (project file). ${verdict.why} Delegate this change to orchestrator:haiku-coder. docs/prd/ is writable (at the top of the project or of a git repo inside it): the main session may Write/Edit PRD files there itself (e.g. a PRD from orchestrator:opus-planner). Only the user can turn this guard off, by typing /orchestrator:off (the model cannot call it) or setting ORCH_GUARD=off. If the user asked you to make this edit yourself, tell them why in one line, in their language.`;
      if (streak >= DENY_STREAK) reason += ` This is denial ${streak} in a row: stop retrying edits; delegate the change to orchestrator:haiku-coder or ask the user how to proceed.`;
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason,
        },
      }));
    } else if (!(typeof input.agent_id === 'string' && input.agent_id !== '')) {
      resetDenyStreak(input);
    }
  } catch (e) {
    // fail open
    dbg(e);
  }
});

const DENY_STREAK = 3;

// Per-session counter file in the private state dir; empty session id or no usable state dir means no counter.
function denyFile(input) {
  const sid = sanitizeSid(input.session_id);
  const dir = sid === '' ? null : stateDir();
  return dir === null ? null : path.join(dir, `orchestrator-deny-${sid}`);
}

// Adds one to the streak and returns it. Never throws: counter errors must not block the deny.
function bumpDenyStreak(input) {
  try {
    const file = denyFile(input);
    if (file === null) return 0;
    let count = 0;
    try {
      count = Number.parseInt(fs.readFileSync(file, 'utf8'), 10);
    } catch {
      count = 0;
    }
    if (!Number.isInteger(count) || count < 0) count = 0;
    count += 1;
    writeAtomic(file, String(count));
    return count;
  } catch (e) {
    dbg(e);
    return 0;
  }
}

function resetDenyStreak(input) {
  try {
    const file = denyFile(input);
    if (file !== null) fs.rmSync(file, { force: true });
  } catch (e) {
    dbg(e);
  }
}

// docs/prd/ of a repo (or of one of its .claude/worktrees), relative to the repo top.
const PRD_REL = /^(\.claude\/worktrees\/[^/]+\/)?docs\/prd\//;

// True when abs is in docs/prd/ of the closest git repo between it and the project root: the session may be opened in a
// parent folder of the repo. A docs/prd/ deeper inside that repo, or in a folder without .git (dir, or file in a worktree), is not a PRD dir.
function isNestedRepoPrd(abs, root) {
  const file = normalize(abs);
  for (let dir = path.dirname(abs); normalize(dir).startsWith(root + '/'); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return PRD_REL.test(file.slice(normalize(dir).length + 1));
  }
  return false;
}

// { deny: false } or { deny: true, why } (why: one sentence on the small-edit budget for the deny reason).
function decide(input) {
  const allow = { deny: false };
  if (process.env.ORCH_GUARD === 'off') return allow;
  if (typeof input.agent_id === 'string' && input.agent_id !== '') return allow;

  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (typeof target !== 'string' || target === '') return allow;
  if (typeof input.cwd !== 'string') return allow;

  const root = normalize(path.resolve(projectRoot(input.cwd)));
  const file = normalize(path.resolve(input.cwd, target));
  const inside = file === root || file.startsWith(root + '/');
  if (!inside) return allow;

  if (PRD_REL.test(file.slice(root.length + 1)) || isNestedRepoPrd(path.resolve(input.cwd, target), root)) return allow;

  const mode = currentMode(input.transcript_path);
  if (mode === 'off') return allow;
  const small = smallEdit(input, file, mode);
  return small.ok ? allow : { deny: true, why: small.why };
}

// Small-edit budget per user request: at most SMALL_FILES files and SMALL_LINES changed lines of direct main-session Edit/Write.
// Returns { ok: true } after recording the edit, else { ok: false, why }. Unknown size or untracked budget is never small.
function smallEdit(input, file, mode) {
  const maxFiles = posInt(process.env.ORCH_SMALL_FILES, 2);
  const maxLines = posInt(process.env.ORCH_SMALL_LINES, 30);
  const limit = `${maxFiles} files and ${maxLines} changed lines per request`;
  const no = (why) => ({ ok: false, why });
  if (process.env.ORCH_SMALL_EDIT === 'off') return no('Direct small edits are off (ORCH_SMALL_EDIT=off).');
  if (mode === 'team' || mode === 'autopilot') return no(`Direct small edits are not used in ${mode} mode.`);
  if (input.tool_name !== 'Edit' && input.tool_name !== 'Write') return no('Only Edit and Write can be direct small edits.');
  const stateFile = smallEditFile(input.session_id);
  if (stateFile === null) return no('The small-edit budget cannot be tracked in this session.');
  const lines = changedLines(input.tool_name, input.tool_input, path.resolve(input.cwd, input.tool_input.file_path));
  if (lines === null) return no(`The size of this edit is unknown, so it does not count as a small edit (limit ${limit}).`);

  let state = { files: [], lines: 0 };
  try {
    const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (Array.isArray(s?.files) && s.files.every((f) => typeof f === 'string') && Number.isInteger(s?.lines) && s.lines >= 0) state = s;
  } catch (e) {
    if (e?.code !== 'ENOENT') dbg(e);
  }
  const files = state.files.includes(file) ? state.files : [...state.files, file];
  const total = state.lines + lines;
  if (files.length > maxFiles || total > maxLines) {
    return no(`Direct small edits are limited to ${limit}; with this edit this request would reach ${files.length} files and ${total} changed lines.`);
  }
  if (!writeAtomic(stateFile, JSON.stringify({ files, lines: total }))) return no('The small-edit budget cannot be tracked in this session.');
  return { ok: true };
}

const MAX_READ = 1024 * 1024;

// Changed lines of one Edit/Write call, or null when unknown (bad input, unreadable or large file).
// Edit: old_string vs new_string without shared leading/trailing lines; replace_all multiplies by the occurrences in the file.
// Write: the existing file vs the new content the same way; a new file counts all its lines.
function changedLines(tool, ti, abs) {
  if (tool === 'Edit') {
    if (typeof ti.old_string !== 'string' || typeof ti.new_string !== 'string' || ti.old_string === '') return null;
    let n = 1;
    if (ti.replace_all === true) {
      const text = readSmall(abs);
      if (text === null) return null;
      n = Math.max(1, text.split(ti.old_string).length - 1);
    }
    return diffLines(ti.old_string, ti.new_string) * n;
  }
  if (typeof ti.content !== 'string') return null;
  let st = null;
  try {
    st = fs.statSync(abs);
  } catch (e) {
    if (e?.code !== 'ENOENT') return null;
  }
  if (st === null) return diffLines('', ti.content);
  const old = st.isFile() ? readSmall(abs) : null;
  return old === null ? null : diffLines(old, ti.content);
}

function readSmall(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > MAX_READ) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

// Lines that differ between a and b after removing the lines they share at the start and at the end (one hunk, an upper bound).
function diffLines(a, b) {
  const split = (t) => (t === '' ? [] : t.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));
  const x = split(a);
  const y = split(b);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  let j = 0;
  while (j < x.length - i && j < y.length - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
  return Math.max(x.length - i - j, y.length - i - j);
}

function projectRoot(cwd) {
  const env = process.env.CLAUDE_PROJECT_DIR;
  if (typeof env === 'string' && env !== '') return env;
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
    }).trim();
    if (top) return top;
  } catch (e) {
    dbg(e);
    // not a git repo
  }
  return cwd;
}

// Forward slashes, no trailing slash; lowercase on Windows and macOS so comparisons are case-insensitive.
function normalize(p) {
  let s = p.split(path.sep).join('/');
  if (process.platform === 'win32' || process.platform === 'darwin') s = s.toLowerCase();
  return s.replace(/\/+$/, '');
}
