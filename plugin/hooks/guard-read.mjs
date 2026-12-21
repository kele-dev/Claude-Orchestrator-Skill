#!/usr/bin/env node
// PreToolUse hook for Read: denies ONCE per file per session a main-session whole-file Read (no offset/limit) of a large file
// (over 2000 lines or 100 KB); page-ranged reads and pdf/image/notebook files are allowed. A repeated identical Read is allowed (marker file in the private per-user state dir, never followed if a symlink). Subagents are untouched.
// Kill switch: ORCH_READ_GUARD=off; also inactive after /orchestrator:off (same transcript check as guard-edit). Fails open on malformed input, missing session id or any error (prints nothing, exits 0).
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeDbg, orchestrationOff, readBytes, readStdin, sanitizeSid, stateDir } from './lib.mjs';

const dbg = makeDbg('guard-read');
const MAX_BYTES = 100 * 1024;
const MAX_LINES = 2000;

readStdin((raw) => {
  try {
    if (process.env.ORCH_READ_GUARD === 'off') return;
    const input = JSON.parse(raw);
    if (typeof input?.agent_id === 'string' && input.agent_id !== '') return;
    const ti = input?.tool_input;
    const file = ti?.file_path;
    if (typeof file !== 'string' || file === '') return;
    if (ti.offset !== undefined && ti.offset !== null) return;
    if (ti.limit !== undefined && ti.limit !== null) return;
    if (ti.pages !== undefined && ti.pages !== null && ti.pages !== '') return;
    if (/\.(pdf|png|jpe?g|gif|webp|bmp|svg|ipynb)$/i.test(file)) return;
    const sid = sanitizeSid(input.session_id);
    if (sid === '') return;

    const st = statSync(file);
    if (!st.isFile()) return;
    const lines = st.size > MAX_LINES && st.size <= MAX_BYTES ? countLines(file, st.size) : null;
    const big = st.size > MAX_BYTES || (lines !== null && lines > MAX_LINES);
    if (!big) return;
    const dir = stateDir();
    if (dir === null) return;
    const marker = join(dir, `orchestrator-read-${sid}-${createHash('sha1').update(file).digest('hex').slice(0, 16)}`);
    let seen = null;
    try { seen = lstatSync(marker); } catch { /* no marker yet */ }
    if (seen !== null) return; // already warned (regular file) or unsafe (symlink etc.): allow, never follow or overwrite
    if (orchestrationOff(input.transcript_path)) return;

    try { writeFileSync(marker, '1', { flag: 'wx' }); } catch { return; }
    const kb = Math.round(st.size / 1024);
    const size = lines !== null ? `${lines} lines, ${kb} KB` : `${kb} KB`;
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `orchestrator: ${file} is large (${size}); a whole-file Read costs many tokens. Read only the part you need: Read with offset and limit (for example offset 1, limit 200 for the top), or Grep -n for a symbol and then Read from that line, or ask the Explore agent. If you really need the whole file, repeat the same Read and it will be allowed. Set ORCH_READ_GUARD=off to disable this guard. Explain this to the user in their language.`,
      },
    }));
  } catch (e) {
    // fail open
    dbg(e);
  }
});

// Newline count of a file at most MAX_BYTES long (callers pass size <= MAX_BYTES).
function countLines(file, size) {
  const fd = openSync(file, 'r');
  try {
    const buf = readBytes(fd, 0, Math.min(size, MAX_BYTES));
    let n = 0;
    for (const b of buf) if (b === 10) n++;
    return n;
  } finally {
    closeSync(fd);
  }
}
