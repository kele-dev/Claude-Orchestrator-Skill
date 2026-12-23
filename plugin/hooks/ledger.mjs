#!/usr/bin/env node
// SubagentStop hook: appends one line per orchestrator delegation ({ts, tier, status, agent_id}) to <store>/delegations.jsonl, capped at 1000 lines once over 256 KB.
// Stats mode: `node ledger.mjs --stats <store>` prints one LEDGER line with the pass rate per tier over the last STATS_DAYS days, counting one result per agent_id (its last known status).
// Store computation: lib.cachedStoreFor (per-session cache of lib.storeFor, primed by session-info and trim-output). Fails open: any error prints nothing and exits 0; never blocks.
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cachedStoreFor, makeDbg, readBytes, readStdin, writeAtomic } from './lib.mjs';

const dbg = makeDbg('ledger');

const TIERS = ['haiku-coder', 'sonnet-dev', 'opus-planner', 'opus-reviewer'];
const CAP_BYTES = 256 * 1024;
const CAP_LINES = 1000;
const NONE = 'LEDGER: no delegations';
const STATS_DAYS = 30;


const TAIL_BYTES = 1048576;

// Scans assistant entries of a JSONL transcript newest first (reads at most the last TAIL_BYTES); returns the first
// non-null pick(message.content), else ''.
function lastAssistant(path, pick) {
  if (typeof path !== 'string' || path === '') return '';
  let fd = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const lines = readBytes(fd, start, size - start).toString('utf8').split('\n');
    if (start > 0) lines.shift(); // partial first line
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"assistant"')) continue;
      let entry;
      try {
        entry = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (entry?.type !== 'assistant') continue;
      const picked = pick(entry.message?.content);
      if (picked !== null) return picked;
    }
  } catch (e) {
    dbg(e);
  } finally {
    if (fd !== null) closeSync(fd);
  }
  return '';
}

// Text of the last assistant entry; '' when none.
function lastAssistantText(path) {
  return lastAssistant(path, (content) => {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
  });
}

// input.message of the last SubagentHandback tool_use in the last assistant entry that has one; '' when none.
function lastHandback(path) {
  return lastAssistant(path, (content) => {
    if (!Array.isArray(content)) return null;
    for (let i = content.length - 1; i >= 0; i--) {
      const p = content[i];
      if (p?.type === 'tool_use' && p.name === 'SubagentHandback' && typeof p.input?.message === 'string') return p.input.message;
    }
    return null;
  });
}

const LOCK_WAIT_MS = 500;
const LOCK_STALE_MS = 5000;

// Lock ownership: each run writes its own token (pid + random) into <store>/delegations.lock with flag 'wx'; only the
// token's owner caps the file and removes the lock. Retries for ~LOCK_WAIT_MS. Stale takeover (lock older than
// LOCK_STALE_MS) is rename-based: renameSync is atomic, so only one taker moves a given lock file; the taker then checks
// the moved file is still the stale one it saw (same content AND still old). If it moved a fresh lock of another writer
// instead, it puts that lock back (linkSync) and waits. Every retry path checks the deadline first. Returns true when held.
function takeLock(lock, token) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  const sleep = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  for (;;) {
    if (Date.now() >= deadline) return false;
    try {
      writeFileSync(lock, token, { flag: 'wx' });
      return true;
    } catch (e) {
      if (e?.code !== 'EEXIST') {
        dbg(e);
        return false;
      }
    }
    const r = tryTakeover(lock, token);
    if (r === 'retry') continue; // deadline checked at the top of the loop
    if (Date.now() >= deadline) return false;
    sleep();
  }
}

// One stale-lock takeover attempt. 'retry': try wx again at once (lock gone or stale lock removed); 'wait': sleep first.
function tryTakeover(lock, token) {
  let seen;
  try {
    seen = readFileSync(lock, 'utf8');
    if (Date.now() - statSync(lock).mtimeMs <= LOCK_STALE_MS) return 'wait';
  } catch (e) {
    if (e?.code === 'ENOENT') return 'retry';
    dbg(e);
    return 'wait';
  }
  const moved = lock + '.' + token + '.stale';
  try {
    renameSync(lock, moved);
  } catch (e) {
    if (e?.code === 'ENOENT') return 'retry';
    dbg(e);
    return 'wait';
  }
  try {
    // An empty fresh lock (writer not yet written) also matches seen === '', so the mtime check is required.
    if (readFileSync(moved, 'utf8') === seen && Date.now() - statSync(moved).mtimeMs > LOCK_STALE_MS) {
      unlinkSync(moved);
      return 'retry';
    }
  } catch (e) {
    dbg(e);
    return 'wait';
  }
  // We moved a fresh lock of another writer: put it back (EEXIST: a third writer already holds the name).
  try {
    linkSync(moved, lock);
  } catch (e) {
    if (e?.code !== 'EEXIST') dbg(e);
  }
  try {
    unlinkSync(moved);
  } catch (e) {
    dbg(e);
  }
  return 'wait';
}

// True when the lock holds this run's token (false on any error).
function ownsLock(lock, token) {
  try {
    return readFileSync(lock, 'utf8') === token;
  } catch {
    return false;
  }
}

// Keeps only the last CAP_LINES lines when the file is over CAP_BYTES.
function capFile(file) {
  try {
    if (!existsSync(file) || statSync(file).size <= CAP_BYTES) return;
    const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l !== '');
    writeAtomic(file, lines.slice(-CAP_LINES).map((l) => l + '\n').join(''));
  } catch (e) {
    dbg(e);
  }
}

// Multi-word statuses the agents write (agents/*.md); matched as a phrase so "API ERROR" is not cut to "API".
const PHRASES = ['NEEDS ARCHITECTURE DECISION', 'API ERROR'];

// Status from the text after "STATUS:": a known multi-word phrase, else the first word (upper case).
function statusOf(rest) {
  const words = String(rest).toUpperCase().replace(/[^A-Z_]+/g, ' ').trim();
  for (const p of PHRASES) if (words === p || words.startsWith(p + ' ')) return p;
  return words.split(' ')[0];
}

// Status of the last STATUS line in text; '' when none.
function findStatus(text) {
  const ms = [...String(text).matchAll(/^[ \t>*_-]*STATUS[ \t*_]*:[ \t*_]*([A-Za-z_][^\r\n]*)/gim)];
  return ms.length ? statusOf(ms[ms.length - 1][1]) : '';
}

function record(input) {
  const tier = String(input?.agent_type ?? '').replace(/^orchestrator:/, '');
  if (!TIERS.includes(tier)) return;
  const cwd = typeof input?.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd();
  const text = typeof input?.last_assistant_message === 'string' ? input.last_assistant_message : lastAssistantText(input?.agent_transcript_path);
  const status = findStatus(text) || findStatus(lastHandback(input?.agent_transcript_path)) || '?';

  const store = cachedStoreFor(cwd, input?.session_id);
  mkdirSync(store, { recursive: true });
  const file = join(store, 'delegations.jsonl');
  const line = JSON.stringify({ ts: new Date().toISOString(), tier, status, agent_id: String(input?.agent_id ?? '') }) + '\n';
  // Cap and append under a lock so parallel SubagentStop hooks cannot lose lines; cap only while this run still owns the
  // lock (token check), otherwise append only (never drop the record). Release removes the lock only when we own it.
  const lock = join(store, 'delegations.lock');
  const token = `${process.pid}.${randomBytes(6).toString('hex')}`;
  const held = takeLock(lock, token);
  try {
    if (held && ownsLock(lock, token)) capFile(file);
    appendFileSync(file, line);
  } finally {
    if (held && ownsLock(lock, token)) {
      try { unlinkSync(lock); } catch (e) { dbg(e); }
    }
  }
}

// Pass rate per tier from <store>/delegations.jsonl over the last STATS_DAYS days, one result per agent_id (last known status wins); bad lines and unknown tiers are skipped,
// records older than the window are skipped (an unparseable ts is kept). "?" (no STATUS found) is unknown, "API ERROR" (or a legacy "API" record) is an API error and
// "FINDINGS" (a review that found problems) is a findings count; none of them counts as a pass or a failure.
function stats(dir) {
  if (typeof dir !== 'string' || dir === '') return 'LEDGER: unavailable (no store given)';
  const counts = new Map();
  let skippedOld = 0;
  try {
    const cutoff = Date.now() - STATS_DAYS * 24 * 60 * 60 * 1000;
    // agent_id -> record; a later '?' never replaces a stored status. Empty agent_id records are kept apart (keyed by line).
    const byAgent = new Map();
    let n = 0;
    for (const line of readFileSync(join(dir, 'delegations.jsonl'), 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        continue;
      }
      if (!TIERS.includes(r?.tier)) continue;
      const t = Date.parse(r.ts);
      if (!Number.isNaN(t) && t < cutoff) {
        skippedOld++;
        continue;
      }
      const id = String(r.agent_id ?? '');
      const key = id === '' ? `#${n++}` : id;
      if (!byAgent.has(key) || r.status !== '?') byAgent.set(key, r);
    }
    for (const r of byAgent.values()) {
      const c = counts.get(r.tier) ?? { pass: 0, decided: 0, unknown: 0, api: 0, findings: 0 };
      if (r.status === '?') {
        c.unknown++;
      } else if (r.status === 'API ERROR' || r.status === 'API') {
        c.api++;
      } else if (r.status === 'FINDINGS') {
        c.findings++;
      } else {
        c.decided++;
        if (r.status === 'SUCCESS' || r.status === 'PASS') c.pass++;
      }
      counts.set(r.tier, c);
    }
  } catch (e) {
    dbg(e);
  }
  const parts = TIERS.filter((t) => counts.has(t)).map((t) => {
    const c = counts.get(t);
    const head = c.decided > 0 ? `${c.pass}/${c.decided} pass` : 'n/a (no pass or fail recorded)';
    return `${t} ${head}${c.findings > 0 ? `, ${c.findings} findings` : ''}${c.unknown > 0 ? `, ${c.unknown} unknown` : ''}${c.api > 0 ? `, ${c.api} api error` : ''}`;
  });
  if (parts.length) return `LEDGER: ${parts.join(', ')} (last ${STATS_DAYS} days)`;
  return skippedOld > 0 ? `LEDGER: no delegations in the last ${STATS_DAYS} days` : NONE;
}

if (process.argv[2] === '--stats') {
  try {
    process.stdout.write(stats(process.argv[3]) + '\n');
  } catch (e) {
    dbg(e);
    process.stdout.write(NONE + '\n');
  }
} else {
  readStdin((raw) => {
    try {
      record(JSON.parse(raw));
    } catch (e) {
      // fail open
      dbg(e);
    }
  });
}
