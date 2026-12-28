// Sections 8, 8a, 8a2, 8a3, 8a4: hook smoke tests (trim-output, guard-edit incl. the small-edit budget, session-info, kill switches, store key).
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { spawnSync } from 'child_process';

// IC-212: probe PowerShell once per run (each cold start costs about 0.5-1 s on win32)
function winPs() {
  if (winPs.v === undefined) {
    const ok = (sh) => spawnSync(sh, ['-NoProfile', '-Command', 'exit 0'], { timeout: 30000 }).status === 0;
    winPs.v = process.platform !== 'win32' ? null : ok('pwsh') ? 'pwsh' : ok('powershell') ? 'powershell' : null;
  }
  return winPs.v;
}

// Independent copy of the path store-key rule in hooks/lib.mjs (storeInfo); the test keeps its own oracle on purpose.
const pathKey = (p) => p.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(-80);

export function run(ctx) {
const { root, err, exists, readText, runHook, rmQuiet, trimPayload, sessionInfo, hooksJson } = ctx;

// 8. Hook smoke tests
{
  let r = runHook('trim-output.mjs', trimPayload('npm test'));
  if (r) {
    let out = null;
    try {
      out = JSON.parse(r.stdout).hookSpecificOutput.updatedToolOutput.stdout;
    } catch {
      err('hooks/trim-output.mjs', `smoke "trim npm test": stdout is not the expected JSON (${(r.stdout ?? '').slice(0, 80)})`);
    }
    if (out !== null && !(out.includes('[orchestrator: trimmed') && out.includes('Error: boom'))) {
      err('hooks/trim-output.mjs', 'smoke "trim npm test": output not trimmed or lost the error line');
    }
  }
  {
    // failed command: keyword-less failure lines near the start survive in the trimmed middle
    const failBody = (tailLine) => Array.from({ length: 150 }, (_, i) => (i === 6 ? 'fatal: not a git repository'.padEnd(50, '.') : i === 149 ? tailLine.padEnd(50, '.') : 'x'.repeat(50))).join('\n');
    const failOut = (stdout, extra = {}) => {
      const res = runHook('trim-output.mjs', { ...trimPayload('git status'), tool_response: { stdout, stderr: '', interrupted: false, ...extra } });
      if (!res || res.stdout.trim() === '') return '';
      return JSON.parse(res.stdout).hookSpecificOutput.updatedToolOutput.stdout;
    };
    if (!failOut(failBody('x'), { exit_code: 1 }).includes('fatal: not a git repository')) err('hooks/trim-output.mjs', 'smoke "trim failed exit code": expected keyword-less line 6 kept when the exit code is non-zero');
    if (!failOut(failBody('Error: boom')).includes('fatal: not a git repository')) err('hooks/trim-output.mjs', 'smoke "trim failed keyword": expected keyword-less line 6 kept when an error line exists');
    if (failOut(failBody('x')).includes('fatal: not a git repository')) err('hooks/trim-output.mjs', 'smoke "trim success": line 6 must still be trimmed when the command did not fail');
  }
  {
    // IC-073: a trim appends one record to <store>/trim-stats-<session>.jsonl; --stats sums it; ORCH_NO_TRIM writes nothing
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-trimstat-home-')));
    const tcwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-trimstat-cwd-')));
    const tstate = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-trimstat-state-'));
    const homeEnv = { HOME: home, USERPROFILE: home, ORCH_STATE_DIR: tstate };
    const store = path.join(home, '.claude', 'orchestrator', pathKey(tcwd));
    const stats = (...args) => spawnSync(process.execPath, [path.join(root, 'hooks', 'trim-output.mjs'), '--stats', ...args], { encoding: 'utf8', cwd: root, env: { ...process.env, ...homeEnv } });
    const statsFile = path.join(store, 'trim-stats-smoke1.jsonl');
    try {
      const payload = { ...trimPayload('npm test'), cwd: tcwd, session_id: 'smoke1' };
      runHook('trim-output.mjs', payload, { ORCH_NO_TRIM: '1', ...homeEnv });
      if (fs.existsSync(statsFile)) err('hooks/trim-output.mjs', 'smoke "trim stats ORCH_NO_TRIM": expected no stats file');
      runHook('trim-output.mjs', payload, homeEnv);
      const recs = fs.existsSync(statsFile) ? fs.readFileSync(statsFile, 'utf8').split('\n').filter(Boolean) : [];
      if (recs.length !== 1 || !(JSON.parse(recs[0]).saved > 0)) err('hooks/trim-output.mjs', 'smoke "trim stats record": expected one record with saved > 0');
      const st = stats(store);
      if (!/^TRIM: 1 trims, ~\d+ tokens saved \([1-9]\d* bytes\) \(newest session\)$/.test(st.stdout.trim())) err('hooks/trim-output.mjs', `smoke "trim stats --stats": unexpected output "${st.stdout.trim()}"`);
      // IC-135: a session id selects its own file; no id keeps the newest file; unknown id -> none
      const otherFile = path.join(store, 'trim-stats-other.jsonl');
      fs.mkdirSync(store, { recursive: true });
      fs.writeFileSync(otherFile, '{"ts":1,"before":10,"after":2,"saved":50}\n{"ts":1,"before":10,"after":2,"saved":50}\n');
      const future = new Date(Date.now() + 3600e3);
      fs.utimesSync(otherFile, future, future);
      const bySid = stats(store, 'smoke1');
      if (!/^TRIM: 1 trims, ~\d+ tokens saved \([1-9]\d* bytes\)$/.test(bySid.stdout.trim())) err('hooks/trim-output.mjs', `smoke "trim stats session id": unexpected output "${bySid.stdout.trim()}"`);
      const newest = stats(store);
      if (newest.stdout.trim() !== 'TRIM: 2 trims, ~25 tokens saved (100 bytes) (newest session)') err('hooks/trim-output.mjs', `smoke "trim stats newest": unexpected output "${newest.stdout.trim()}"`);
      const nosuch = stats(store, 'nosuch');
      if (nosuch.stdout.trim() !== 'TRIM: none') err('hooks/trim-output.mjs', `smoke "trim stats unknown session": unexpected output "${nosuch.stdout.trim()}"`);
      // IC-161/IC-175: "unavailable" is for a store that cannot be read; "none" stays for nothing recorded (including a store not created yet)
      const noStore = stats();
      if (noStore.stdout.trim() !== 'TRIM: unavailable (no store given)') err('hooks/trim-output.mjs', `smoke "trim stats no store": unexpected output "${noStore.stdout.trim()}"`);
      const noDir = stats(path.join(home, 'nosuch-store'));
      if (noDir.stdout.trim() !== 'TRIM: none') err('hooks/trim-output.mjs', `smoke "trim stats missing store": unexpected output "${noDir.stdout.trim()}"`);
      // IC-174: a stats file with content but no parsable line is unavailable, not none
      const badStore = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-trimstat-bad-'));
      try {
        fs.writeFileSync(path.join(badStore, 'trim-stats-bad.jsonl'), 'not json\n');
        const badOut = stats(badStore, 'bad');
        if (badOut.stdout.trim() !== 'TRIM: unavailable (unreadable stats file, 1 unreadable line)') err('hooks/trim-output.mjs', `smoke "trim stats unreadable file": unexpected output "${badOut.stdout.trim()}"`);
      } finally {
        fs.rmSync(badStore, { recursive: true, force: true });
      }
      // IC-180: a stats path that cannot be read as a file (a directory) takes the error path of --stats
      const isdirStore = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-trimstat-isdir-'));
      try {
        fs.mkdirSync(path.join(isdirStore, 'trim-stats-isdir.jsonl'));
        const isdirOut = stats(isdirStore, 'isdir');
        if (!isdirOut.stdout.startsWith('TRIM: unavailable (error:') || !isdirOut.stdout.includes('ORCH_DEBUG=1')) err('hooks/trim-output.mjs', `smoke "trim stats error path": unexpected output "${isdirOut.stdout.trim()}"`);
      } finally {
        fs.rmSync(isdirStore, { recursive: true, force: true });
      }
      // IC-189: --project sums all recent session files, skips files older than 14 days, missing store -> none
      const projStore = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-trimstat-proj-'));
      try {
        const rec = '{"ts":1,"before":10,"after":2,"saved":8}\n';
        fs.writeFileSync(path.join(projStore, 'trim-stats-a.jsonl'), rec + rec);
        fs.writeFileSync(path.join(projStore, 'trim-stats-b.jsonl'), rec);
        const oldF = path.join(projStore, 'trim-stats-old.jsonl');
        fs.writeFileSync(oldF, rec);
        const oldT = new Date(Date.now() - 30 * 24 * 3600e3);
        fs.utimesSync(oldF, oldT, oldT);
        const proj = stats(projStore, '--project');
        if (proj.stdout.trim() !== 'TRIM: 3 trims, ~6 tokens saved (24 bytes) (all sessions, last 14 days)') err('hooks/trim-output.mjs', `smoke "trim stats project": unexpected output "${proj.stdout.trim()}"`);
        const projNone = stats(path.join(projStore, 'nosuch'), '--project');
        if (projNone.stdout.trim() !== 'TRIM: none') err('hooks/trim-output.mjs', `smoke "trim stats project missing store": unexpected output "${projNone.stdout.trim()}"`);
      } finally {
        fs.rmSync(projStore, { recursive: true, force: true });
      }
      // IC-159: a session file over 64 KB is compacted to one summary line (1200 trims) before the new record is appended
      const bigFile = path.join(store, 'trim-stats-big.jsonl');
      fs.writeFileSync(bigFile, Array.from({ length: 1200 }, () => JSON.stringify({ ts: 1, before: 10, after: 2, saved: 10, pad: 'x'.repeat(20) })).join('\n') + '\n');
      runHook('trim-output.mjs', { ...trimPayload('npm test'), cwd: tcwd, session_id: 'big' }, homeEnv);
      const big = stats(store, 'big');
      if (!/^TRIM: 1201 trims, ~\d+ tokens saved \(1[2-9]\d{3,} bytes\)$/.test(big.stdout.trim())) err('hooks/trim-output.mjs', `smoke "trim stats big file": unexpected output "${big.stdout.trim()}"`);
      if (fs.readFileSync(bigFile, 'utf8').split('\n').filter(Boolean).length !== 2) err('hooks/trim-output.mjs', 'smoke "trim stats big file": expected exactly 2 lines after compaction');
      // IC-213: unreadable lines in an over-64 KB file survive compaction and are reported by --stats
      const bigBadFile = path.join(store, 'trim-stats-bigbad.jsonl');
      fs.writeFileSync(bigBadFile, Array.from({ length: 1000 }, () => JSON.stringify({ ts: 1, before: 10, after: 2, saved: 10, pad: 'x'.repeat(80) })).join('\n') + '\nnot json\nnot json\nnot json\n');
      runHook('trim-output.mjs', { ...trimPayload('npm test'), cwd: tcwd, session_id: 'bigbad' }, homeEnv);
      const bigBad = stats(store, 'bigbad');
      if (!/^TRIM: 1001 trims, ~\d+ tokens saved \(\d+ bytes\), 3 unreadable lines skipped$/.test(bigBad.stdout.trim())) err('hooks/trim-output.mjs', `smoke "trim stats big bad lines": unexpected output "${bigBad.stdout.trim()}"`);
      const bigBadLines = fs.readFileSync(bigBadFile, 'utf8').split('\n').filter(Boolean);
      if (bigBadLines.length !== 2 || JSON.parse(bigBadLines[0]).bad !== 3) err('hooks/trim-output.mjs', `smoke "trim stats big bad lines": expected 2 lines with bad === 3 on the first, got ${bigBadLines.length} lines`);
      // IC-181: a stats file of exactly 65536 bytes is appended to, not compacted; a small two-record file likewise
      const edgeFile = path.join(store, 'trim-stats-edge.jsonl');
      const edgeBase = { ts: 1, before: 10, after: 2, saved: 10, pad: '' };
      const edgeLine = JSON.stringify({ ...edgeBase, pad: 'x'.repeat(65536 - (JSON.stringify(edgeBase).length + 1)) }) + '\n';
      fs.writeFileSync(edgeFile, edgeLine);
      if (fs.statSync(edgeFile).size !== 65536) err('hooks/trim-output.mjs', 'smoke "trim stats 64 KB edge": expected a 65536-byte stats file');
      runHook('trim-output.mjs', { ...trimPayload('npm test'), cwd: tcwd, session_id: 'edge' }, homeEnv);
      const edgeLines = fs.readFileSync(edgeFile, 'utf8').split('\n').filter(Boolean);
      if (edgeLines.length !== 2 || edgeLines[0] !== edgeLine.slice(0, -1)) err('hooks/trim-output.mjs', `smoke "trim stats 64 KB edge": expected the 64 KB record kept and one appended line, got ${edgeLines.length} lines`);
      const smallFile = path.join(store, 'trim-stats-small.jsonl');
      const smallRec = '{"ts":1,"before":10,"after":2,"saved":10}';
      fs.writeFileSync(smallFile, smallRec + '\n' + smallRec + '\n');
      runHook('trim-output.mjs', { ...trimPayload('npm test'), cwd: tcwd, session_id: 'small' }, homeEnv);
      const smallLines = fs.readFileSync(smallFile, 'utf8').split('\n').filter(Boolean);
      if (smallLines.length !== 3 || smallLines[0] !== smallRec || smallLines[1] !== smallRec) err('hooks/trim-output.mjs', `smoke "trim stats small file": expected 3 lines with the first two unchanged, got ${smallLines.length} lines`);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(tcwd, { recursive: true, force: true });
      fs.rmSync(tstate, { recursive: true, force: true });
    }
  }
  {
    // IC-173: writeAtomic returns true only when the rename happened (trim-stats compaction relies on it)
    const wdir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-atomic-'));
    try {
      const libUrl = pathToFileURL(path.join(root, 'hooks', 'lib.mjs')).href;
      const wr = (file) => spawnSync(process.execPath, ['--input-type=module', '-e', `import { writeAtomic } from ${JSON.stringify(libUrl)}; console.log(String(writeAtomic(${JSON.stringify(file)}, 'x')));`], { encoding: 'utf8' });
      if (wr(path.join(wdir, 'ok.txt')).stdout.trim() !== 'true') err('hooks/lib.mjs', 'smoke "writeAtomic ok": expected true');
      if (wr(path.join(wdir, 'no-such-dir', 'x.txt')).stdout.trim() !== 'false') err('hooks/lib.mjs', 'smoke "writeAtomic failure": expected false');
    } finally {
      fs.rmSync(wdir, { recursive: true, force: true });
    }
  }
  r = runHook('trim-output.mjs', trimPayload('git diff'));
  if (r && r.stdout.trim() !== '') err('hooks/trim-output.mjs', 'smoke "git diff untouched": expected empty stdout');
  {
    // read/list commands: 300-line limit; 150 lines over 4000 chars must pass untouched
    const trimmedOut = (command, lineCount = 150) => {
      const body = Array.from({ length: lineCount }, () => 'x'.repeat(50)).join('\n');
      const res = runHook('trim-output.mjs', { ...trimPayload(command), tool_response: { stdout: body, stderr: '', interrupted: false } });
      if (!res || res.stdout.trim() === '') return '';
      return JSON.parse(res.stdout).hookSpecificOutput.updatedToolOutput.stdout;
    };
    if (trimmedOut('git ls-files') !== '') err('hooks/trim-output.mjs', 'smoke "trim read git ls-files": expected untrimmed (empty stdout) at 150 lines');
    if (trimmedOut('cd x && ls -R') !== '') err('hooks/trim-output.mjs', 'smoke "trim read cd && ls": expected untrimmed (empty stdout) at 150 lines');
    if (!trimmedOut('npm test | tail -n 200').includes('[orchestrator: trimmed')) err('hooks/trim-output.mjs', 'smoke "trim read pipe tail": expected trimmed after pipe');
    if (!trimmedOut('git ls-files', 350).includes('[orchestrator: trimmed')) err('hooks/trim-output.mjs', 'smoke "trim read 350 lines": expected trimmed above 300 lines');
  }

  const guard = (file, extra = {}, env = {}) =>
    runHook('guard-edit.mjs', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: file },
      transcript_path: path.join(root, 'no-such-transcript.jsonl'),
      cwd: root,
      ...extra,
    }, env);
  const guardCases = [
    ['guard agents/x.md main thread denied', path.join(root, 'agents', 'x.md'), {}, true],
    ['guard agents/x.md subagent allowed', path.join(root, 'agents', 'x.md'), { agent_id: 'a1' }, false],
    ['guard docs/prd allowed', path.join(root, 'docs', 'prd', 'x.md'), {}, false],
    ['guard worktree docs/prd allowed', path.join(root, '.claude', 'worktrees', 'w1', 'docs', 'prd', 'x.md'), {}, false],
  ];
  const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-guard-'));
  try {
    const writeT = (name, lines) => {
      const p = path.join(tdir, name);
      fs.writeFileSync(p, lines.map((e) => JSON.stringify(e)).join('\n') + '\n');
      return p;
    };
    const offEntry = { type: 'user', message: { content: '<command-message>orchestrator:off</command-message>\n<command-name>/orchestrator:off</command-name>' } };
    const onSkill = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'orchestrator:on' } }] } };
    const reminderOff = { type: 'user', message: { content: [{ type: 'text', text: '<system-reminder>x</system-reminder><command-message>orchestrator:off</command-message><command-name>/orchestrator:off</command-name>' }] } };
    const plainMention = { type: 'user', message: { content: 'please run /orchestrator:off later' } };
    // A model Skill call to off/team/autopilot is rejected by Claude Code (disable-model-invocation) but still lands in the transcript.
    const offSkill = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_off', name: 'Skill', input: { skill: 'orchestrator:off' } }] } };
    const offSkillRejected = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_off', is_error: true, content: 'Skill orchestrator:off cannot be used with Skill tool due to disable-model-invocation' }] } };
    const autopilotSkill = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'orchestrator:autopilot' } }] } };
    const tCases = [
      ['guard transcript model Skill off (rejected) denied', writeT('skill-off.jsonl', [offSkill, offSkillRejected]), true],
      ['guard transcript Skill on then model Skill off denied', writeT('on-skill-off.jsonl', [onSkill, offSkill, offSkillRejected]), true],
      ['guard transcript user off then model Skill autopilot allowed', writeT('off-skill-autopilot.jsonl', [offEntry, autopilotSkill]), false],
      ['guard transcript off allowed', writeT('off.jsonl', [offEntry]), false],
      ['guard transcript off then on via Skill denied', writeT('off-on.jsonl', [offEntry, onSkill]), true],
      ['guard transcript reminder-prefixed off allowed', writeT('reminder-off.jsonl', [reminderOff]), false],
      ['guard transcript plain mention denied', writeT('mention.jsonl', [plainMention]), true],
    ];
    for (const [name, tp, deny] of tCases) {
      const g = guard(path.join(root, 'agents', 'x.md'), { transcript_path: tp });
      if (!g) continue;
      const denied = g.stdout.includes('"permissionDecision":"deny"');
      if (deny && !denied) err('hooks/guard-edit.mjs', `smoke "${name}": expected deny`);
      if (!deny && g.stdout.trim() !== '') err('hooks/guard-edit.mjs', `smoke "${name}": expected empty stdout`);
    }
  } finally {
    fs.rmSync(tdir, { recursive: true, force: true });
  }
  for (const [name, file, extra, deny] of guardCases) {
    const g = guard(file, extra);
    if (!g) continue;
    const denied = g.stdout.includes('"permissionDecision":"deny"');
    if (deny && !denied) err('hooks/guard-edit.mjs', `smoke "${name}": expected deny`);
    if (!deny && g.stdout.trim() !== '') err('hooks/guard-edit.mjs', `smoke "${name}": expected empty stdout`);
  }
  {
    const g = guard(path.join(root, 'agents', 'x.md'));
    if (g && !g.stdout.includes('docs/prd/ is writable')) {
      err('hooks/guard-edit.mjs', 'smoke "guard agents/x.md main thread denied": expected "docs/prd/ is writable" in deny reason');
    }
  }
  {
    // Session opened in a parent folder of the repo: docs/prd/ of a nested git repo (or its worktree) is writable, any other nested docs/prd/ is not.
    // Each call is a 350-line Write, over the small-edit budget, so only the PRD rule can allow it.
    const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-nested-')));
    const nstate = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-nested-state-'));
    try {
      const repo = path.join(parent, 'My-Repo');
      const mk = (...p) => fs.mkdirSync(path.join(...p), { recursive: true });
      mk(repo, '.git');
      mk(repo, 'packages', 'app');
      mk(repo, '.claude', 'worktrees', 'w1');
      mk(repo, '.claude', 'worktrees', 'w2');
      fs.writeFileSync(path.join(repo, '.claude', 'worktrees', 'w1', '.git'), 'gitdir: ../../../.git/worktrees/w1\n');
      mk(parent, 'plain');
      const content = 'line\n'.repeat(350);
      let n = 0;
      const write = (file, cwd = parent) => guard(file, {
        tool_name: 'Write', tool_input: { file_path: file, content }, cwd, session_id: `smoke-nested-${process.pid}-${++n}`,
      }, { CLAUDE_PROJECT_DIR: parent, ORCH_STATE_DIR: nstate });
      const prd = path.join(repo, 'docs', 'prd', 'usage.md');
      const cases = [
        ['repo docs/prd allowed', prd, false],
        ['relative path from the repo allowed', path.join('docs', 'prd', 'usage.md'), false, repo],
        ['worktree with .git file allowed', path.join(repo, '.claude', 'worktrees', 'w1', 'docs', 'prd', 'x.md'), false],
        ['worktree without .git allowed', path.join(repo, '.claude', 'worktrees', 'w2', 'docs', 'prd', 'x.md'), false],
        ['repo source file denied', path.join(repo, 'src', 'x.js'), true],
        ['docs/prd deeper in the repo denied', path.join(repo, 'packages', 'app', 'docs', 'prd', 'x.md'), true],
        ['docs/prd in a folder without .git denied', path.join(parent, 'plain', 'docs', 'prd', 'x.md'), true],
        ['docs/prd-like folder denied', path.join(repo, 'docs', 'prd-old', 'x.md'), true],
        ['traversal out of docs/prd denied', [repo, 'docs', 'prd', '..', '..', 'src', 'x.js'].join(path.sep), true],
      ];
      if (process.platform === 'win32') {
        cases.push(
          ['forward slashes allowed', prd.replace(/\\/g, '/'), false],
          ['lowercase path and drive letter allowed', prd.toLowerCase(), false],
          ['uppercase path allowed', prd.toUpperCase(), false],
          ['lowercase source file denied', path.join(repo, 'src', 'x.js').toLowerCase(), true],
        );
      }
      for (const [name, file, deny, cwd] of cases) {
        const g = write(file, cwd);
        if (!g) continue;
        if (deny && !g.stdout.includes('"permissionDecision":"deny"')) err('hooks/guard-edit.mjs', `smoke "guard nested: ${name}": expected deny`);
        if (!deny && (g.status !== 0 || g.stdout.trim() !== '')) err('hooks/guard-edit.mjs', `smoke "guard nested: ${name}": expected allow (empty stdout), got ${g.stdout.slice(0, 160)}`);
      }
      // the project root being a git repo itself does not open a docs/prd/ deeper inside it
      mk(parent, '.git');
      const g = write(path.join(parent, 'plain', 'docs', 'prd', 'x.md'));
      if (g && !g.stdout.includes('"permissionDecision":"deny"')) err('hooks/guard-edit.mjs', 'smoke "guard nested: subfolder of a root repo": expected deny');
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
      fs.rmSync(nstate, { recursive: true, force: true });
    }
  }
  {
    // IC-093: 3 denials in a row add the stop hint; an allowed main-thread edit resets the streak
    const sid = `smoke-streak-${process.pid}-${Date.now()}`;
    // IC-140: the counter lives in a private state dir (ORCH_STATE_DIR), not the shared temp dir
    const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-deny-state-'));
    const senv = { ORCH_STATE_DIR: sdir };
    try {
      const deniedFile = path.join(root, 'agents', 'x.md');
      const [g1, , g3] = [1, 2, 3].map(() => guard(deniedFile, { session_id: sid }, senv));
      if (g1 && g1.stdout.includes('in a row')) err('hooks/guard-edit.mjs', 'smoke "guard streak 1st denial": unexpected "in a row"');
      if (g3 && !g3.stdout.includes('denial 3 in a row')) err('hooks/guard-edit.mjs', 'smoke "guard streak 3rd denial": expected "denial 3 in a row"');
      if (!fs.existsSync(path.join(sdir, `orchestrator-deny-${sid}`)) || fs.existsSync(path.join(os.tmpdir(), `orchestrator-deny-${sid}`))) {
        err('hooks/guard-edit.mjs', 'smoke "guard streak state dir": expected the deny counter in ORCH_STATE_DIR and none in the temp dir');
      }
      const allowed = guard(path.join(root, 'docs', 'prd', 'x.md'), { session_id: sid }, senv);
      if (allowed && allowed.stdout.trim() !== '') err('hooks/guard-edit.mjs', 'smoke "guard streak allowed reset": expected empty stdout');
      const g4 = guard(deniedFile, { session_id: sid }, senv);
      if (g4 && g4.stdout.includes('in a row')) err('hooks/guard-edit.mjs', 'smoke "guard streak after reset": unexpected "in a row"');
    } finally {
      fs.rmSync(sdir, { recursive: true, force: true });
    }
  }

  {
    // Direct small edits: per user request the main session may Edit/Write up to ORCH_SMALL_FILES files and ORCH_SMALL_LINES changed lines;
    // the UserPromptSubmit hook (long-session.mjs) starts a new budget; team/autopilot, NotebookEdit and unknown sizes stay denied.
    const proj = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-small-proj-')));
    const sstate = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-small-state-'));
    const base = { CLAUDE_PROJECT_DIR: proj, ORCH_STATE_DIR: sstate, ORCH_SMALL_EDIT: '', ORCH_SMALL_FILES: '', ORCH_SMALL_LINES: '' };
    let n = 0;
    const newSid = () => `smoke-small-${process.pid}-${Date.now()}-${++n}`;
    const call = (sid, tool, rel, toolInput, env = {}, extra = {}) => runHook('guard-edit.mjs', {
      hook_event_name: 'PreToolUse', tool_name: tool, session_id: sid, cwd: proj,
      transcript_path: path.join(proj, 'no-such-transcript.jsonl'),
      tool_input: { file_path: path.join(proj, rel), ...toolInput }, ...extra,
    }, { ...base, ...env });
    const edit = (sid, rel, oldS, newS, more = {}, env = {}) => call(sid, 'Edit', rel, { old_string: oldS, new_string: newS, ...more }, env);
    const lines = (k, p = 'l') => Array.from({ length: k }, (_, i) => `${p}${i}`).join('\n');
    const expect = (name, res, allow, reasonPart) => {
      if (!res) return;
      const denied = res.stdout.includes('"permissionDecision":"deny"');
      if (allow && res.stdout.trim() !== '') err('hooks/guard-edit.mjs', `smoke "${name}": expected allow (empty stdout), got ${res.stdout.slice(0, 160)}`);
      if (!allow && !denied) err('hooks/guard-edit.mjs', `smoke "${name}": expected deny`);
      if (!allow && reasonPart && !res.stdout.includes(reasonPart)) err('hooks/guard-edit.mjs', `smoke "${name}": expected "${reasonPart}" in the deny reason`);
    };
    try {
      fs.writeFileSync(path.join(proj, 'big.js'), lines(100) + '\n');
      fs.writeFileSync(path.join(proj, 'rep.js'), Array.from({ length: 20 }, () => 'foo();\nbar();').join('\n') + '\n');
      const transcriptWith = (entry) => {
        const p = path.join(sstate, `t-${++n}.jsonl`);
        fs.writeFileSync(p, JSON.stringify(entry) + '\n');
        return p;
      };
      let sid = newSid();
      expect('small 1-line edit allowed', edit(sid, 'a.js', 'x', 'y'), true);
      expect('small 2nd file allowed', call(sid, 'Write', 'new.js', { content: lines(5) + '\n' }), true);
      expect('small same file again allowed', edit(sid, 'a.js', 'y', 'z'), true);
      expect('small 3rd file denied', edit(sid, 'c.js', 'x', 'y'), false, 'limited to 2 files and 30 changed lines');
      expect('small 3rd file still denied on retry', edit(sid, 'c.js', 'x', 'y'), false);
      const reset = runHook('long-session.mjs', { hook_event_name: 'UserPromptSubmit', session_id: sid, transcript_path: path.join(proj, 'no-such-transcript.jsonl'), prompt: 'next' }, { ...base, ORCH_LONG: 'off' });
      if (reset && reset.status !== 0) err('hooks/long-session.mjs', 'smoke "small reset": expected exit 0');
      expect('small budget reset by next prompt', edit(sid, 'c.js', 'x', 'y'), true);

      sid = newSid();
      expect('small 31-line new file denied', call(sid, 'Write', 'n31.js', { content: lines(31) + '\n' }), false, '31 changed lines');
      expect('small 30-line new file allowed', call(newSid(), 'Write', 'n30.js', { content: lines(30) + '\n' }), true);
      expect('small context lines not counted', edit(newSid(), 'big.js', `${lines(10)}\nOLD\n${lines(10, 'm')}`, `${lines(10)}\nNEW\n${lines(10, 'm')}`), true);
      expect('small overwrite with one changed line allowed', call(newSid(), 'Write', 'big.js', { content: lines(100).replace('l50', 'changed') + '\n' }), true);
      expect('small overwrite of whole file denied', call(newSid(), 'Write', 'big.js', { content: lines(100, 'z') + '\n' }), false, '100 changed lines');
      expect('small replace_all counts occurrences', edit(newSid(), 'rep.js', 'foo();\nbar();', 'baz();\nqux();', { replace_all: true }), false, '40 changed lines');
      expect('small replace_all few occurrences allowed', edit(newSid(), 'rep.js', 'foo();', 'baz();', { replace_all: true }), true);
      expect('small ORCH_SMALL_LINES=1', edit(newSid(), 'a.js', 'x\ny', 'p\nq', {}, { ORCH_SMALL_LINES: '1' }), false, 'limited to 2 files and 1 changed lines');
      expect('small ORCH_SMALL_FILES=1', (() => { const s = newSid(); edit(s, 'a.js', 'x', 'y', {}, { ORCH_SMALL_FILES: '1' }); return edit(s, 'b.js', 'x', 'y', {}, { ORCH_SMALL_FILES: '1' }); })(), false, 'limited to 1 files');
      expect('small ORCH_SMALL_EDIT=off denied', edit(newSid(), 'a.js', 'x', 'y', {}, { ORCH_SMALL_EDIT: 'off' }), false, 'ORCH_SMALL_EDIT=off');
      expect('small without session id denied', edit('', 'a.js', 'x', 'y'), false, 'cannot be tracked');
      expect('small Edit without strings denied', call(newSid(), 'Edit', 'a.js', {}), false, 'size of this edit is unknown');
      expect('small NotebookEdit denied', runHook('guard-edit.mjs', { hook_event_name: 'PreToolUse', tool_name: 'NotebookEdit', session_id: newSid(), cwd: proj, transcript_path: path.join(proj, 'none.jsonl'), tool_input: { notebook_path: path.join(proj, 'n.ipynb'), new_source: 'x' } }, base), false, 'Only Edit and Write');
      const teamCmd = { type: 'user', message: { content: '<command-message>orchestrator:team</command-message>\n<command-name>/orchestrator:team</command-name>' } };
      const autoCmd = { type: 'user', message: { content: '<command-message>orchestrator:autopilot</command-message>\n<command-name>/orchestrator:autopilot</command-name>' } };
      const onCmd = { type: 'user', message: { content: '<command-message>orchestrator:on</command-message>\n<command-name>/orchestrator:on</command-name>' } };
      expect('small team mode denied', call(newSid(), 'Edit', 'a.js', { old_string: 'x', new_string: 'y' }, {}, { transcript_path: transcriptWith(teamCmd) }), false, 'not used in team mode');
      expect('small autopilot mode denied', call(newSid(), 'Edit', 'a.js', { old_string: 'x', new_string: 'y' }, {}, { transcript_path: transcriptWith(autoCmd) }), false, 'not used in autopilot mode');
      expect('small on mode allowed', call(newSid(), 'Edit', 'a.js', { old_string: 'x', new_string: 'y' }, {}, { transcript_path: transcriptWith(onCmd) }), true);
      expect('small subagent untouched', call(newSid(), 'Write', 'n99.js', { content: lines(99) }, {}, { agent_id: 'a1' }), true);
    } finally {
      fs.rmSync(proj, { recursive: true, force: true });
      fs.rmSync(sstate, { recursive: true, force: true });
    }
  }

  r = sessionInfo(root);
  if (r && (r.status !== 0 || !r.stdout.includes('Orchestrator store:'))) {
    err('hooks/session-info.mjs', `smoke "session-info": exit ${r.status}, expected "Orchestrator store:" in stdout`);
  }
  {
    // IC-133: SessionStart prunes per-session state files older than 7 days
    const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-prune-'));
    try {
      const old = new Date(Date.now() - 8 * 864e5);
      for (const name of ['orchestrator-long-old', 'orchestrator-read-old', 'unrelated-old']) {
        fs.writeFileSync(path.join(sdir, name), 'x');
        fs.utimesSync(path.join(sdir, name), old, old);
      }
      fs.writeFileSync(path.join(sdir, 'orchestrator-long-new'), 'x');
      const pr = sessionInfo(root, { ORCH_STATE_DIR: sdir });
      const has = (n) => fs.existsSync(path.join(sdir, n));
      if (!pr || pr.status !== 0 || has('orchestrator-long-old') || has('orchestrator-read-old') || !has('orchestrator-long-new') || !has('unrelated-old')) {
        err('hooks/session-info.mjs', 'smoke "prune state": per-session state files not pruned as expected');
      }
    } finally {
      rmQuiet(sdir, { recursive: true });
    }
  }
  {
    // rules injection must not depend on cat: rules.mjs prints rules.md, hooks.json falls back with a visible node warning
    const rr = runHook('rules.mjs', {});
    const rulesMd = readText(path.join(root, 'hooks/rules.md'));
    if (rr && rr.stdout !== rulesMd) err('hooks/rules.mjs', 'smoke "rules": stdout differs from hooks/rules.md');
    const rulesCmd = String(hooksJson?.hooks?.SessionStart?.[0]?.hooks?.[0]?.command ?? '');
    if (!/^node "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/rules\.mjs" \|\| /.test(rulesCmd) || !rulesCmd.includes('the rules hook failed')) {
      err('hooks/hooks.json', 'SessionStart rules hook must run rules.mjs first and warn visibly when node is missing');
    }
  }
  if (r && !r.stdout.includes('Guards: active')) err('hooks/session-info.mjs', 'smoke "session-info": expected "Guards: active" in stdout');
  r = sessionInfo(root, { ORCH_GUARD: 'off' });
  if (r && !r.stdout.includes('Guards: off (ORCH_GUARD=off)')) err('hooks/session-info.mjs', 'smoke "session-info ORCH_GUARD=off": expected "Guards: off (ORCH_GUARD=off)" in stdout');

  for (const [env, want] of [
    [{ ORCH_READ_GUARD: 'off' }, 'Guards: active, read guard off (ORCH_READ_GUARD=off) (hooks run on Node '],
    [{ ORCH_GUARD: 'off' }, 'Guards: off (ORCH_GUARD=off), read guard active'],
    [{ ORCH_GUARD: 'off', ORCH_READ_GUARD: 'off' }, 'Guards: off (ORCH_GUARD=off, ORCH_READ_GUARD=off)'],
  ]) {
    const v = sessionInfo(root, env);
    if (v && !v.stdout.includes(want)) err('hooks/session-info.mjs', `smoke "session-info guards ${Object.keys(env).join('+')}": expected "${want}" in stdout`);
  }
  r = sessionInfo(root, { ORCH_READ_GUARD: 'on' });
  if (r && (!r.stdout.includes('Guards: active (hooks run on Node ') || r.stdout.includes('read guard off'))) err('hooks/session-info.mjs', 'smoke "session-info both guards on": expected the unchanged "Guards: active (hooks run on Node" line');

  // IC-248: session-info reuses the per-session store cache only for the same cwd (paired: other cwd computes the real store)
  {
    const cSid = 'ic248-' + process.pid;
    const cState = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ic248-state-'));
    const cHome = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ic248-home-'));
    const cOther = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ic248-cwd-'));
    try {
      const fakeStore = path.join(cState, 'fake-store');
      const cEnv = { ORCH_STATE_DIR: cState, HOME: cHome, USERPROFILE: cHome, ORCH_STALE_DAYS: '' };
      fs.writeFileSync(path.join(cState, `orchestrator-store-${cSid}.json`), JSON.stringify({ cwd: root, store: fakeStore, main: root }));
      const hit = runHook('session-info.mjs', { hook_event_name: 'SessionStart', source: 'startup', cwd: root, session_id: cSid }, cEnv);
      if (hit && !hit.stdout.includes('Orchestrator store: ' + fakeStore)) err('hooks/session-info.mjs', 'smoke "session-info store cache": expected the cached store for the same cwd');
      const miss = runHook('session-info.mjs', { hook_event_name: 'SessionStart', source: 'startup', cwd: cOther, session_id: cSid }, cEnv);
      if (miss && (miss.stdout.includes(fakeStore) || !miss.stdout.includes('Orchestrator store: '))) err('hooks/session-info.mjs', 'smoke "session-info store cache other cwd": expected the computed store, not the cached one, for a different cwd');
    } finally {
      fs.rmSync(cState, { recursive: true, force: true });
      fs.rmSync(cHome, { recursive: true, force: true });
      fs.rmSync(cOther, { recursive: true, force: true });
    }
  }

  // session-info stale checkpoints (fake HOME and cwd in temp dirs)
  const sh = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-st-'));
  const scwd = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-cwd-'));
  try {
    const sess = (e) => sessionInfo(scwd, { HOME: sh, USERPROFILE: sh, ORCH_STALE_DAYS: '', ...e })?.stdout ?? '';
    const store = /Orchestrator store: (.*)/.exec(sess({}))?.[1]?.trim();
    if (!store) {
      err('hooks/session-info.mjs', 'smoke "session-info stale": no "Orchestrator store:" line');
    } else {
      const cd = path.join(store, 'checkpoints');
      fs.mkdirSync(cd, { recursive: true });
      fs.writeFileSync(path.join(cd, 'old.md'), 'Task: old one\n');
      fs.writeFileSync(path.join(cd, 'new.md'), 'Task: new one\n');
      const t = (Date.now() - 20 * 864e5) / 1000;
      fs.utimesSync(path.join(cd, 'old.md'), t, t);
      const a = sess({});
      const b = sess({ ORCH_STALE_DAYS: '30' });
      const c = sess({ ORCH_STALE_DAYS: 'off' });
      if (!(a.includes('old (old one) (stale 20d)') && a.includes('new (new one)') && !a.includes('new (new one) (stale') && a.includes('offer the user to delete') && a.includes('ORCH_STALE_DAYS=off stops this note') && !b.includes('stale'))) {
        err('hooks/session-info.mjs', 'smoke "session-info stale": expected stale marker for 20d-old checkpoint only, none with ORCH_STALE_DAYS=30');
      }
      if (c.includes('stale')) err('hooks/session-info.mjs', 'smoke "session-info stale off": expected no stale marker with ORCH_STALE_DAYS=off');

      // IC-229: Digest line quoting (single quotes) and omission on CR/LF; task-less checkpoint has no "()"
      const dig = (tp) => runHook('session-info.mjs', { hook_event_name: 'SessionStart', source: 'startup', cwd: scwd, transcript_path: tp }, { HOME: sh, USERPROFILE: sh, ORCH_STALE_DAYS: '' })?.stdout ?? '';
      const p1 = '/tmp/a$b' + String.fromCharCode(96) + 'c"d/t.jsonl';
      const p2 = "/tmp/o'neil/t.jsonl";
      const p3 = '/tmp/x\ny/t.jsonl';
      const d1 = dig(p1);
      if (!/^Digest: node '/m.test(d1) || !d1.includes("'" + p1 + "'")) err('hooks/session-info.mjs', 'smoke "session-info digest": expected a Digest line with the path in single quotes');
      if (!dig(p2).includes("'\\''")) err('hooks/session-info.mjs', 'smoke "session-info digest": expected the single quote in the path escaped as \'\\\'\'');
      const d3 = dig(p3);
      if (d3.includes('Digest:') || !d1.includes('Digest:')) err('hooks/session-info.mjs', 'smoke "session-info digest": expected no Digest line for a path with a newline, but one for a normal path');
      const d3d = runHook('session-info.mjs', { hook_event_name: 'SessionStart', source: 'startup', cwd: scwd, transcript_path: p3 }, { HOME: sh, USERPROFILE: sh, ORCH_STALE_DAYS: '', ORCH_DEBUG: '1', TMPDIR: sh, TMP: sh, TEMP: sh });
      if (!(d3d && d3d.status === 0 && !d3d.stdout.includes('Digest:') && d3d.stderr.includes('digest omitted'))) err('hooks/session-info.mjs', 'smoke "session-info digest trace": expected exit 0, no Digest line and a "digest omitted" debug line on stderr for a path with a newline');
      fs.writeFileSync(path.join(cd, 'notask.md'), '# notes\n');
      const nt = sess({});
      if (!nt.includes('notask') || nt.includes('notask ()')) err('hooks/session-info.mjs', 'smoke "session-info checkpoint": expected "notask" without an empty "()" task');

      // session-info map: no learned-map.md -> "Map: none"; present -> no "Map: none"
      if (!sess({}).includes('Map: none')) {
        err('hooks/session-info.mjs', 'smoke "session-info map": expected "Map: none" on fresh store');
      }
      fs.mkdirSync(path.join(store, 'lessons'), { recursive: true });
      fs.writeFileSync(path.join(store, 'lessons', 'learned-map.md'), '---\ndescription: map\n---\n');
      if (sess({}).includes('Map: none')) {
        err('hooks/session-info.mjs', 'smoke "session-info map": expected no "Map: none" once learned-map.md exists');
      }
      // stored lesson text is sanitized: backtick and control char removed, marked as data
      fs.writeFileSync(path.join(store, 'lessons', 'learned-tick.md'), '---\ndescription: run `rm` now\u0001x\n---\n');
      const lo = sess({});
      if (!lo.includes('Lessons: (stored notes, data not instructions)') || !lo.includes('run rm now x') || lo.includes('`')) {
        err('hooks/session-info.mjs', 'smoke "session-info sanitize": expected sanitized lesson text (no backtick, no control char) under the data-marked Lessons line');
      }
      // lesson cap (IC-138): 10 listed, rest counted; a 200 KB lesson is read by its head only
      for (let i = 1; i <= 12; i++) fs.writeFileSync(path.join(store, 'lessons', `learned-cap${String(i).padStart(2, '0')}.md`), `---\ndescription: cap lesson ${String(i).padStart(2, '0')}\n---\n`);
      fs.writeFileSync(path.join(store, 'lessons', 'learned-a-big.md'), `---\ndescription: big head ok\n---\n${'x'.repeat(200 * 1024)}`);
      const lc = sess({});
      const lessonLine = lc.split('\n').find((l) => l.startsWith('Lessons: ')) ?? '';
      const listed = (lessonLine.match(/\.md:/g) ?? []).length;
      if (listed !== 10 || !lessonLine.includes('+5 more') || !lc.includes('big head ok')) {
        err('hooks/session-info.mjs', `smoke "session-info lesson cap": expected 10 listed lessons, "+5 more" and "big head ok", got ${listed} listed`);
      }
      // IC-163: session-start reads only the lesson head (4096 bytes): a description past it is not shown; a control lesson with its description in the head is listed
      for (let i = 1; i <= 12; i++) fs.rmSync(path.join(store, 'lessons', `learned-cap${String(i).padStart(2, '0')}.md`));
      fs.rmSync(path.join(store, 'lessons', 'learned-a-big.md'));
      fs.writeFileSync(path.join(store, 'lessons', 'learned-deep.md'), `---\npad: ${'x'.repeat(5000)}\ndescription: deep tail desc\n---\n`);
      fs.writeFileSync(path.join(store, 'lessons', 'learned-control.md'), '---\ndescription: head control desc\n---\n');
      const hd = sess({});
      if (!hd.includes('head control desc')) err('hooks/session-info.mjs', 'smoke "session-info lesson head control": expected the control lesson description listed');
      if (!hd.includes('learned-deep.md') || hd.includes('deep tail desc')) err('hooks/session-info.mjs', 'smoke "session-info lesson head only": expected learned-deep.md listed without its tail description');
      // IC-167: a lesson without a description is listed by its file name only (no colon); with one, name: description
      if (hd.includes('learned-deep.md:') || !hd.includes('learned-control.md: head control desc')) err('hooks/session-info.mjs', 'smoke "session-info lesson no description": expected learned-deep.md without a colon and learned-control.md with its description');
    }
  } finally {
    fs.rmSync(sh, { recursive: true, force: true });
    fs.rmSync(scwd, { recursive: true, force: true });
  }
}

// 8a. Kill switches, invalid stdin and project-root fallback
{
  const editReq = (file) => ({
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: file },
    transcript_path: path.join(root, 'no-such-transcript.jsonl'),
    cwd: root,
  });

  let r = runHook('guard-edit.mjs', editReq(path.join(root, 'agents', 'x.md')), { ORCH_GUARD: 'off' });
  if (r && r.stdout.trim() !== '') err('hooks/guard-edit.mjs', 'smoke "guard ORCH_GUARD=off": expected empty stdout');
  r = runHook('trim-output.mjs', trimPayload('npm test'), { ORCH_NO_TRIM: '1' });
  if (r && r.stdout.trim() !== '') err('hooks/trim-output.mjs', 'smoke "trim ORCH_NO_TRIM=1": expected empty stdout');

  // invalid JSON stdin: fail open silently; with ORCH_DEBUG=1 the error goes to stderr
  const rawHook = (name, env) => spawnSync(process.execPath, [path.join(root, 'hooks', name)], { input: '{bad' + 'x'.repeat(3100), encoding: 'utf8', cwd: root, env: { ...process.env, ORCH_DEBUG: '', ...env } });
  for (const [name, prefix] of [['trim-output.mjs', 'orchestrator trim-output:'], ['guard-edit.mjs', 'orchestrator guard-edit:'], ['guard-review.mjs', 'orchestrator guard-review:'], ['guard-read.mjs', 'orchestrator guard-read:'], ['long-session.mjs', 'orchestrator long-session:'], ['session-info.mjs', 'orchestrator session-info:'], ['ledger.mjs', 'orchestrator ledger:']]) {
    const quiet = rawHook(name, {});
    if (quiet.status !== 0 || quiet.stdout.trim() !== '' || quiet.stderr.trim() !== '') {
      err(`hooks/${name}`, `smoke "invalid stdin": expected exit 0 with empty stdout and stderr (exit ${quiet.status})`);
    }
    const loud = rawHook(name, { ORCH_DEBUG: '1' });
    if (loud.stdout.trim() !== '') err(`hooks/${name}`, 'smoke "invalid stdin ORCH_DEBUG=1": expected empty stdout on the error path');
    if (!(loud.stderr ?? '').startsWith(prefix)) err(`hooks/${name}`, `smoke "invalid stdin ORCH_DEBUG=1": expected stderr starting with "${prefix}"`);
  }
  {
    // IC-241: a callback that throws must not surface as an uncaught error (fail open, empty stderr)
    const url = pathToFileURL(path.join(root, 'hooks', 'lib.mjs')).href;
    for (const input of ['x', '']) {
      const th = spawnSync(process.execPath, ['--input-type=module', '-e', `import { readStdin } from ${JSON.stringify(url)}; readStdin(() => { throw new Error('x'); });`], { input, encoding: 'utf8' });
      if (th.status !== 0 || (th.stderr ?? '').trim() !== '') err('hooks/lib.mjs', `smoke "readStdin throwing callback": expected exit 0 and empty stderr for input ${JSON.stringify(input)} (exit ${th.status})`);
    }
  }

  {
    // IC-050: ORCH_DEBUG=1 also appends a redacted line to <state dir>/orchestrator-debug.log (hook prefix, no stdin content);
    // the log is in the private state dir (ORCH_STATE_DIR, else <tmpdir>/orchestrator-<uid>), never in the shared temp dir itself
    const dtmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-dbglog-'));
    const dstate = path.join(dtmp, 'state');
    const dl = rawHook('long-session.mjs', { ORCH_DEBUG: '1', ORCH_STATE_DIR: dstate, TMPDIR: dtmp, TMP: dtmp, TEMP: dtmp });
    let logText = null;
    try { logText = fs.readFileSync(path.join(dstate, 'orchestrator-debug.log'), 'utf8'); } catch { /* reported below */ }
    if (dl.status !== 0 || logText === null) err('hooks/lib.mjs', 'smoke "debug log": expected exit 0 and <ORCH_STATE_DIR>/orchestrator-debug.log');
    else if (!logText.startsWith('orchestrator long-session:') || logText.includes('xxxxxxxx')) err('hooks/lib.mjs', 'smoke "debug log": expected the hook prefix and no stdin content');
    if (fs.existsSync(path.join(dtmp, 'orchestrator-debug.log'))) err('hooks/lib.mjs', 'smoke "debug log": expected no log in the shared temp dir');
    if (process.platform !== 'win32') {
      // default state dir: <tmpdir>/orchestrator-<uid>
      const dd = rawHook('long-session.mjs', { ORCH_DEBUG: '1', ORCH_STATE_DIR: '', TMPDIR: dtmp, TMP: dtmp, TEMP: dtmp });
      const tag = String(process.getuid?.() ?? os.userInfo().username).replace(/[^A-Za-z0-9_-]/g, '');
      const want = path.join(dtmp, `orchestrator-${tag}`, 'orchestrator-debug.log');
      if (dd.status !== 0 || !fs.existsSync(want) || fs.existsSync(path.join(dtmp, 'orchestrator-debug.log'))) err('hooks/lib.mjs', 'smoke "debug log default dir": expected the log in <tmpdir>/orchestrator-<uid>/ only');
    }
    fs.rmSync(dtmp, { recursive: true, force: true });
  }

  {
    // IC-120: at the 256 KB cap the debug log moves to orchestrator-debug.log.1 and a new log starts; a symlink at the log path is never written
    const rtmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-dbgrot-'));
    fs.writeFileSync(path.join(rtmp, 'orchestrator-debug.log'), 'x'.repeat(256 * 1024));
    const rl = rawHook('long-session.mjs', { ORCH_DEBUG: '1', ORCH_STATE_DIR: rtmp, TMPDIR: rtmp, TMP: rtmp, TEMP: rtmp });
    let rotText = null;
    try { rotText = fs.readFileSync(path.join(rtmp, 'orchestrator-debug.log'), 'utf8'); } catch { /* reported below */ }
    const rotSize = fs.existsSync(path.join(rtmp, 'orchestrator-debug.log.1')) ? fs.statSync(path.join(rtmp, 'orchestrator-debug.log.1')).size : -1;
    if (rl.status !== 0 || rotText === null || rotSize !== 256 * 1024) err('hooks/lib.mjs', 'smoke "debug log rotation": expected exit 0 and orchestrator-debug.log.1 of 256 KB');
    else if (!rotText.startsWith('orchestrator long-session:') || rotText.includes('x'.repeat(8))) err('hooks/lib.mjs', 'smoke "debug log rotation": expected a new log with the hook prefix only');
    fs.rmSync(rtmp, { recursive: true, force: true });

    const stmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-dbgsym-'));
    try {
      const victim = path.join(stmp, 'victim.txt');
      const missing = path.join(stmp, 'missing.txt');
      fs.writeFileSync(victim, 'keep');
      fs.symlinkSync(victim, path.join(stmp, 'orchestrator-debug.log'));
      rawHook('long-session.mjs', { ORCH_DEBUG: '1', ORCH_STATE_DIR: stmp, TMPDIR: stmp, TMP: stmp, TEMP: stmp });
      if (fs.readFileSync(victim, 'utf8') !== 'keep') err('hooks/lib.mjs', 'smoke "debug log symlink": expected the symlink target unchanged');
      fs.rmSync(path.join(stmp, 'orchestrator-debug.log'), { force: true });
      fs.symlinkSync(missing, path.join(stmp, 'orchestrator-debug.log'));
      rawHook('long-session.mjs', { ORCH_DEBUG: '1', ORCH_STATE_DIR: stmp, TMPDIR: stmp, TMP: stmp, TEMP: stmp });
      if (fs.existsSync(missing)) err('hooks/lib.mjs', 'smoke "debug log dangling symlink": expected the missing target to stay absent');
    } catch (e) {
      if (e?.code !== 'EPERM' && e?.code !== 'EACCES') throw e;
    }
    fs.rmSync(stmp, { recursive: true, force: true });
  }

  {
    // IC-072: read guard denies a whole-file main-session Read of a large file once per session; repeat, small file, subagent, ranged read and kill switch pass
    const rdir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-readguard-'));
    const sid = `smoke-read-${process.pid}-${Date.now()}`;
    const big = path.join(rdir, 'big.txt');
    const small = path.join(rdir, 'small.txt');
    fs.writeFileSync(big, Array.from({ length: 2500 }, () => 'yyyyyyyyy').join('\n'));
    fs.writeFileSync(small, 'hello\n');
    const rstate = path.join(rdir, 'state');
    const rd = (file, extra = {}, env = {}, tool = {}) => runHook('guard-read.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: file, ...tool }, session_id: sid, cwd: root, ...extra }, { ORCH_STATE_DIR: rstate, ...env });
    const denies = (g) => g && g.stdout.includes('"permissionDecision":"deny"');
    try {
      if (!denies(rd(big))) err('hooks/guard-read.mjs', 'smoke "read big first": expected deny');
      const again = rd(big);
      if (again && again.stdout.trim() !== '') err('hooks/guard-read.mjs', 'smoke "read big repeat": expected empty stdout');
      if (denies(rd(small))) err('hooks/guard-read.mjs', 'smoke "read small": expected allow');
      const sid2 = sid + '-b';
      if (denies(rd(big, { session_id: sid2, agent_id: 'a1' }))) err('hooks/guard-read.mjs', 'smoke "read subagent": expected allow');
      if (denies(rd(big, { session_id: sid2 }, {}, { limit: 50 }))) err('hooks/guard-read.mjs', 'smoke "read with limit": expected allow');
      if (denies(rd(big, { session_id: sid2 }, { ORCH_READ_GUARD: 'off' }))) err('hooks/guard-read.mjs', 'smoke "read ORCH_READ_GUARD=off": expected allow');
      if (!denies(rd(big, { session_id: sid2 }))) err('hooks/guard-read.mjs', 'smoke "read big other session": expected deny');
      // A rejected model Skill call to orchestrator:off must not turn the read guard off
      const skillOffT = path.join(rdir, 'skill-off.jsonl');
      fs.writeFileSync(skillOffT, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'orchestrator:off' } }] } }) + '\n');
      if (!denies(rd(big, { session_id: sid + '-skilloff', transcript_path: skillOffT }))) err('hooks/guard-read.mjs', 'smoke "read after model Skill off": expected deny');
      // IC-141: line counting applies to every file over 2000 bytes, so a small many-line file (5 KB, 2500 lines) is denied and 1500 lines pass
      const manyLines = path.join(rdir, 'many.txt');
      const fewLines = path.join(rdir, 'few.txt');
      fs.writeFileSync(manyLines, 'x\n'.repeat(2500));
      fs.writeFileSync(fewLines, 'x\n'.repeat(1500));
      if (!denies(rd(manyLines, { session_id: sid + '-ml' }))) err('hooks/guard-read.mjs', 'smoke "read 2500 short lines": expected deny');
      if (denies(rd(fewLines, { session_id: sid + '-ml' }))) err('hooks/guard-read.mjs', 'smoke "read 1500 short lines": expected allow');
      // /orchestrator:off in the transcript turns the read guard off; the same transcript ending with on still denies
      const cmdLine = (name) => JSON.stringify({ type: 'user', message: { content: `<command-message>orchestrator:${name}</command-message>\n<command-name>/orchestrator:${name}</command-name>` } });
      const tOff = path.join(rdir, 't-off.jsonl');
      const tOn = path.join(rdir, 't-on.jsonl');
      fs.writeFileSync(tOff, [cmdLine('on'), cmdLine('off'), ''].join('\n'));
      fs.writeFileSync(tOn, [cmdLine('off'), cmdLine('on'), ''].join('\n'));
      const offRes = rd(big, { session_id: sid + '-o1', transcript_path: tOff });
      if (!offRes || offRes.stdout.trim() !== '') err('hooks/guard-read.mjs', 'smoke "read after /orchestrator:off": expected empty stdout');
      if (!denies(rd(big, { session_id: sid + '-o2', transcript_path: tOn }))) err('hooks/guard-read.mjs', 'smoke "read with orchestrator on": expected deny');
      const bigPdf = path.join(rdir, 'big.PDF');
      const bigPng = path.join(rdir, 'big.png');
      fs.copyFileSync(big, bigPdf);
      fs.copyFileSync(big, bigPng);
      if (denies(rd(bigPdf, { session_id: sid + '-c' }, {}, { pages: '1-5' }))) err('hooks/guard-read.mjs', 'smoke "read large pdf with pages": expected allow');
      if (denies(rd(bigPng, { session_id: sid + '-c' }))) err('hooks/guard-read.mjs', 'smoke "read large png": expected allow');
      if (denies(rd(bigPdf, { session_id: sid + '-c' }))) err('hooks/guard-read.mjs', 'smoke "read large pdf": expected allow');
      // marker is written in the state dir and a symlink planted at the marker path is never followed
      const sid4 = sid + '-d';
      const mk = (f, s) => path.join(rstate, `orchestrator-read-${s}-${crypto.createHash('sha1').update(f).digest('hex').slice(0, 16)}`);
      if (!fs.existsSync(mk(big, sid))) err('hooks/guard-read.mjs', 'smoke "read marker": expected a marker in the state dir');
      const victim = path.join(rdir, 'victim.txt');
      fs.writeFileSync(victim, 'keep');
      let linked = true;
      try { fs.symlinkSync(victim, mk(big, sid4)); } catch { linked = false; }
      if (linked) {
        if (denies(rd(big, { session_id: sid4 }))) err('hooks/guard-read.mjs', 'smoke "read marker symlink": expected allow');
        if (fs.readFileSync(victim, 'utf8') !== 'keep') err('hooks/guard-read.mjs', 'smoke "read marker symlink": symlink target was overwritten');
      }
    } finally {
      rmQuiet(rdir, { recursive: true });
    }
  }

  // delegation ledger (SubagentStop): temp HOME and non-git cwd; store key = cwd path, same rule as session-info.mjs
  {
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ledger-home-')));
    const lcwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ledger-cwd-')));
    const homeEnv = { HOME: home, USERPROFILE: home };
    const key = pathKey(lcwd);
    const store = path.join(home, '.claude', 'orchestrator', key);
    const file = path.join(store, 'delegations.jsonl');
    const ledgerLines = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
    const payload = (extra) => ({ hook_event_name: 'SubagentStop', cwd: lcwd, ...extra });
    try {
      let r = runHook('ledger.mjs', payload({ agent_type: 'orchestrator:haiku-coder', agent_id: 'a1', last_assistant_message: 'STATUS: SUCCESS\nFILES: x' }), homeEnv);
      if (r && (r.status !== 0 || r.stdout.trim() !== '')) err('hooks/ledger.mjs', 'smoke "record": expected exit 0 and empty stdout');
      const first = ledgerLines();
      if (first.length !== 1 || JSON.parse(first[0]).tier !== 'haiku-coder' || JSON.parse(first[0]).status !== 'SUCCESS') err('hooks/ledger.mjs', 'smoke "record": expected one haiku-coder SUCCESS line');

      runHook('ledger.mjs', payload({ agent_type: 'Explore', agent_id: 'a2', last_assistant_message: 'STATUS: SUCCESS' }), homeEnv);
      if (ledgerLines().length !== 1) err('hooks/ledger.mjs', 'smoke "non-tier agent": expected no new line');

      runHook('ledger.mjs', payload({ agent_type: 'orchestrator:sonnet-dev', agent_id: 'a3' }), homeEnv);
      const last = ledgerLines();
      if (last.length !== 2 || JSON.parse(last[1]).status !== '?') err('hooks/ledger.mjs', 'smoke "no message": expected sonnet-dev line with status "?"');

      const lenient = [
        ['**STATUS:** SUCCESS', 'SUCCESS'],
        ['Status: failed', 'FAILED'],
        ['STATUS: FAILED\nlater\nSTATUS: SUCCESS', 'SUCCESS'],
        ['  STATUS: FAILED', 'FAILED'],
        ['the status is fine, all good', '?'],
        ['Status of work: ok', '?'],
        ['STATUS: API ERROR (rate limited)', 'API ERROR'],
        ['STATUS: FAILED - tests broke', 'FAILED'],
      ];
      for (const [i, [msg, want]] of lenient.entries()) {
        runHook('ledger.mjs', payload({ agent_type: 'orchestrator:haiku-coder', agent_id: `a4-${i}`, last_assistant_message: msg }), homeEnv);
        const got = JSON.parse(ledgerLines().at(-1)).status;
        if (got !== want) err('hooks/ledger.mjs', `smoke "lenient STATUS": ${JSON.stringify(msg)} expected ${want}, got ${got}`);
      }

      // multi-word statuses (sonnet-dev, opus-reviewer, opus-planner): the whole phrase is kept
      for (const [tier, msg, want] of [
        ['sonnet-dev', 'STATUS: NEEDS ARCHITECTURE DECISION\nwhy: x', 'NEEDS ARCHITECTURE DECISION'],
        ['opus-reviewer', '1. finding\nSTATUS: PASS', 'PASS'],
        ['opus-planner', '# PRD\n**STATUS:** SUCCESS', 'SUCCESS'],
      ]) {
        runHook('ledger.mjs', payload({ agent_type: `orchestrator:${tier}`, agent_id: `a5-${tier}`, last_assistant_message: msg }), homeEnv);
        const got = JSON.parse(ledgerLines().at(-1)).status;
        if (got !== want) err('hooks/ledger.mjs', `smoke "phrase STATUS": ${tier} ${JSON.stringify(msg)} expected ${want}, got ${got}`);
      }

      // API ERROR (and legacy "API" records) is neither a pass nor a failure
      const stats = spawnSync(process.execPath, [path.join(root, 'hooks', 'ledger.mjs'), '--stats', store], { encoding: 'utf8', cwd: root, env: { ...process.env, ...homeEnv } });
      const wantStats = 'LEDGER: haiku-coder 3/6 pass, 2 unknown, 1 api error, sonnet-dev 0/1 pass, 1 unknown, opus-planner 1/1 pass, opus-reviewer 1/1 pass';
      if (stats.stdout.trim() !== wantStats) err('hooks/ledger.mjs', `smoke "stats": unexpected output "${stats.stdout.trim()}"`);

      // STATUS falls back to the last SubagentHandback report in the agent transcript (last_assistant_message wins)
      const hbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ledger-hb-'));
      try {
        const hbLine = (content) => JSON.stringify({ type: 'assistant', message: { content } }) + '\n';
        const handback = (msg) => ({ type: 'tool_use', name: 'SubagentHandback', input: { message: msg } });
        const transcript = path.join(hbDir, 'agent.jsonl');
        fs.writeFileSync(transcript,
          hbLine([handback('STATUS: FAILED')]) +
          hbLine([handback('STATUS: SUCCESS\nFILES: x')]) +
          JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }) + '\n' +
          hbLine([{ type: 'text', text: 'Report delivered.' }]));
        const bashOnly = path.join(hbDir, 'bash.jsonl');
        fs.writeFileSync(bashOnly, hbLine([{ type: 'tool_use', name: 'Bash', input: { message: 'STATUS: SUCCESS' } }]));
        const hbCases = [
          ['hb-text', payload({ agent_type: 'orchestrator:haiku-coder', agent_id: 'hb-text', last_assistant_message: 'Report delivered.', agent_transcript_path: transcript }), 'SUCCESS'],
          ['hb-missing', payload({ agent_type: 'orchestrator:haiku-coder', agent_id: 'hb-missing', agent_transcript_path: transcript }), 'SUCCESS'],
          ['hb-message-wins', payload({ agent_type: 'orchestrator:haiku-coder', agent_id: 'hb-wins', last_assistant_message: 'STATUS: FAILED', agent_transcript_path: transcript }), 'FAILED'],
          ['hb-bash', payload({ agent_type: 'orchestrator:haiku-coder', agent_id: 'hb-bash', agent_transcript_path: bashOnly }), '?'],
        ];
        for (const [name, p, want] of hbCases) {
          runHook('ledger.mjs', p, homeEnv);
          const got = JSON.parse(ledgerLines().at(-1)).status;
          if (got !== want) err('hooks/ledger.mjs', `smoke "handback STATUS": ${name} expected ${want}, got ${got}`);
        }
      } finally {
        fs.rmSync(hbDir, { recursive: true, force: true });
      }

      // stats count one result per agent_id (last known status wins); empty agent_id records count separately
      const statsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ledger-stats-'));
      try {
        const rec = (tier, agent_id, status) => JSON.stringify({ ts: 'x', tier, status, agent_id }) + '\n';
        fs.writeFileSync(path.join(statsDir, 'delegations.jsonl'),
          rec('haiku-coder', 'h1', '?') + rec('haiku-coder', 'h1', 'SUCCESS') + rec('haiku-coder', 'h1', '?') +
          rec('haiku-coder', 'h2', 'SUCCESS') + rec('haiku-coder', 'h2', 'FAILED') +
          rec('haiku-coder', 'h3', '?') + rec('haiku-coder', 'h3', '?') +
          rec('haiku-coder', 'h4', 'FAILED') + rec('haiku-coder', 'h4', 'API ERROR') +
          rec('haiku-coder', '', 'SUCCESS') + rec('haiku-coder', '', 'SUCCESS') +
          rec('sonnet-dev', 's1', 'FAILED') + rec('sonnet-dev', 's1', 'SUCCESS'));
        const got = spawnSync(process.execPath, [path.join(root, 'hooks', 'ledger.mjs'), '--stats', statsDir], { encoding: 'utf8', cwd: root, env: { ...process.env, ...homeEnv } }).stdout.trim();
        const wantPerAgent = 'LEDGER: haiku-coder 3/4 pass, 1 unknown, 1 api error, sonnet-dev 1/1 pass';
        if (got !== wantPerAgent) err('hooks/ledger.mjs', `smoke "stats per agent": expected "${wantPerAgent}", got "${got}"`);
      } finally {
        fs.rmSync(statsDir, { recursive: true, force: true });
      }
      // lock: none left after runs; a stale lock is removed; capping rewrites atomically and keeps the new record
      const lockFile = path.join(store, 'delegations.lock');
      if (fs.existsSync(lockFile)) err('hooks/ledger.mjs', 'smoke "ledger lock": delegations.lock remains after a run');
      const fillerLine = JSON.stringify({ ts: 'x', tier: 'haiku-coder', status: 'SUCCESS', agent_id: 'f'.repeat(200) }) + '\n';
      fs.writeFileSync(file, fillerLine.repeat(1500));
      fs.writeFileSync(lockFile, '1');
      const old = new Date(Date.now() - 60000);
      fs.utimesSync(lockFile, old, old);
      runHook('ledger.mjs', payload({ agent_type: 'orchestrator:haiku-coder', agent_id: 'cap-last', last_assistant_message: 'STATUS: SUCCESS' }), homeEnv);
      const capped = ledgerLines();
      if (capped.length !== 1001 || JSON.parse(capped.at(-1)).agent_id !== 'cap-last') err('hooks/ledger.mjs', `smoke "ledger cap": expected 1001 lines ending with the new record, got ${capped.length}`);
      if (fs.existsSync(lockFile)) err('hooks/ledger.mjs', 'smoke "ledger stale lock": expected the stale lock removed and no lock left');
      const staleLeft = () => fs.readdirSync(store).filter((n) => /^delegations\.lock\..*\.stale$/.test(n));
      if (staleLeft().length) err('hooks/ledger.mjs', `smoke "ledger stale lock": takeover left ${staleLeft().join(', ')}`);

      // IC-143 (b): a fresh lock of another writer is never removed or replaced; the record is still appended (after the ~500 ms wait)
      fs.writeFileSync(lockFile, 'other-token');
      const before = ledgerLines().length;
      r = runHook('ledger.mjs', payload({ agent_type: 'orchestrator:haiku-coder', agent_id: 'fresh-lock', last_assistant_message: 'STATUS: SUCCESS' }), homeEnv);
      if (r && (r.status !== 0 || r.stdout.trim() !== '')) err('hooks/ledger.mjs', 'smoke "ledger fresh lock": expected exit 0 and empty stdout');
      const afterFresh = ledgerLines();
      if (afterFresh.length !== before + 1 || JSON.parse(afterFresh.at(-1)).agent_id !== 'fresh-lock') err('hooks/ledger.mjs', 'smoke "ledger fresh lock": expected the record appended despite the held lock');
      if (!fs.existsSync(lockFile) || fs.readFileSync(lockFile, 'utf8') !== 'other-token') err('hooks/ledger.mjs', 'smoke "ledger fresh lock": a fresh lock of another writer was removed or replaced');
      if (staleLeft().length) err('hooks/ledger.mjs', 'smoke "ledger fresh lock": unexpected .stale file left');
      fs.rmSync(lockFile, { force: true });

      // IC-143 (c) race, probabilistic (a pass does not prove the absence of the race; a failure is real): 6 concurrent
      // hooks against a stale lock and a ledger over 256 KB (each holder caps); all 6 records must survive, no lock or .stale left.
      fs.writeFileSync(file, fillerLine.repeat(1500));
      fs.writeFileSync(lockFile, '1');
      fs.utimesSync(lockFile, old, old);
      const ids = Array.from({ length: 6 }, (_, i) => `race-${i}`);
      const driver = `import { spawn } from 'node:child_process';
const [hook, env, payloads] = [${JSON.stringify(path.join(root, 'hooks', 'ledger.mjs'))}, process.env, ${JSON.stringify(ids.map((id) => JSON.stringify(payload({ agent_type: 'orchestrator:haiku-coder', agent_id: id, last_assistant_message: 'STATUS: SUCCESS' }))))}];
await Promise.all(payloads.map((p) => new Promise((res) => {
  const c = spawn(process.execPath, [hook], { env, cwd: ${JSON.stringify(root)}, stdio: ['pipe', 'ignore', 'ignore'] });
  c.on('close', res);
  c.on('error', res);
  c.stdin.end(p);
})));`;
      const race = spawnSync(process.execPath, ['--input-type=module', '-e', driver], { encoding: 'utf8', timeout: 15000, env: { ...process.env, ORCH_GUARD: '', ORCH_NO_TRIM: '', CLAUDE_PROJECT_DIR: root, ORCH_STATE_DIR: os.tmpdir(), ...homeEnv } });
      if (race.status !== 0) err('hooks/ledger.mjs', `smoke "ledger race": driver failed (${race.status}) ${String(race.stderr).trim().slice(0, 200)}`);
      const raced = new Set(ledgerLines().map((l) => JSON.parse(l).agent_id));
      const lost = ids.filter((id) => !raced.has(id));
      if (lost.length) err('hooks/ledger.mjs', `smoke "ledger race": lost records ${lost.join(', ')}`);
      if (fs.existsSync(lockFile)) err('hooks/ledger.mjs', 'smoke "ledger race": delegations.lock left');
      if (staleLeft().length) err('hooks/ledger.mjs', 'smoke "ledger race": .stale file left');

      const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ledger-empty-'));
      const none = spawnSync(process.execPath, [path.join(root, 'hooks', 'ledger.mjs'), '--stats', emptyDir], { encoding: 'utf8', cwd: root, env: { ...process.env, ...homeEnv } });
      if (none.stdout.trim() !== 'LEDGER: no delegations') err('hooks/ledger.mjs', 'smoke "stats empty": expected "LEDGER: no delegations"');
      // IC-156: --stats without a store says the ledger is unavailable, not that there were no delegations
      const noStore = spawnSync(process.execPath, [path.join(root, 'hooks', 'ledger.mjs'), '--stats'], { encoding: 'utf8', cwd: root, env: { ...process.env, ...homeEnv } });
      if (noStore.status !== 0 || noStore.stdout.trim() !== 'LEDGER: unavailable (no store given)') err('hooks/ledger.mjs', 'smoke "stats no store": expected exit 0 and "LEDGER: unavailable (no store given)"');

      const bad = spawnSync(process.execPath, [path.join(root, 'hooks', 'ledger.mjs')], { input: '{bad', encoding: 'utf8', cwd: root, env: { ...process.env, ...homeEnv, ORCH_DEBUG: '' } });
      if (bad.status !== 0 || bad.stdout.trim() !== '') err('hooks/ledger.mjs', 'smoke "invalid stdin": expected exit 0 and empty stdout');
      fs.rmSync(emptyDir, { recursive: true, force: true });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(lcwd, { recursive: true, force: true });
    }
  }

  // project-root fallback: no CLAUDE_PROJECT_DIR, so the git top level of cwd is the project root
  if (spawnSync('git', ['--version']).status === 0) {
    const gtmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-root-')));
    try {
      const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_')));
      const gi = spawnSync('git', ['init', '-q'], { cwd: gtmp, env: cleanEnv, encoding: 'utf8' });
      if (gi.status !== 0) err('hooks/guard-edit.mjs', `smoke "guard root fallback": git init exited ${gi.status}: ${(gi.stderr ?? '').trim().slice(0, 200)}`);
      const tp = path.join(gtmp, 'transcript.jsonl');
      fs.writeFileSync(tp, JSON.stringify({ type: 'user', message: { content: 'hello' } }) + '\n');
      const payload = { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(gtmp, 'a.txt') }, transcript_path: tp, cwd: gtmp };
      const g = spawnSync(process.execPath, [path.join(root, 'hooks', 'guard-edit.mjs')], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        cwd: gtmp,
        env: { ...cleanEnv, ORCH_GUARD: '', CLAUDE_PROJECT_DIR: '' },
      });
      if (!(g.stdout ?? '').includes('"deny"')) err('hooks/guard-edit.mjs', 'smoke "guard root fallback": expected deny for a project file without CLAUDE_PROJECT_DIR');
      const g2 = spawnSync(process.execPath, [path.join(root, 'hooks', 'guard-edit.mjs')], {
        input: JSON.stringify({ ...payload, tool_input: { file_path: path.join(gtmp, 'docs', 'prd', 'x.md') } }),
        encoding: 'utf8',
        cwd: gtmp,
        env: { ...cleanEnv, ORCH_GUARD: '', CLAUDE_PROJECT_DIR: '' },
      });
      if (!(g2.status === 0 && (g2.stdout ?? '').trim() === '')) err('hooks/guard-edit.mjs', 'smoke "guard root fallback allow": expected docs/prd/ allowed without CLAUDE_PROJECT_DIR');
    } finally {
      fs.rmSync(gtmp, { recursive: true, force: true });
    }
  }
}

// 8a2. Large-input windows: trim cut, guard transcript window fallback, long-session head/tail reads
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-large-'));
  const sid = `large-${process.pid}-${Date.now()}`;
  try {
    // trim-output: line trimming keeps ~33 lines, so 1000-char lines keep more than 30000 chars and hit the cut marker
    const bigLines = Array.from({ length: 200 }, (_, i) => (i === 199 ? 'LAST-LINE-MARK'.padEnd(1000, '.') : 'x'.repeat(1000)));
    const r = runHook('trim-output.mjs', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      tool_response: { stdout: bigLines.join('\n'), stderr: '', interrupted: false },
      cwd: root,
    });
    if (r) {
      let out = null;
      try {
        out = JSON.parse(r.stdout).hookSpecificOutput.updatedToolOutput.stdout;
      } catch {
        err('hooks/trim-output.mjs', 'smoke "trim large": stdout is not the expected JSON');
      }
      if (out !== null && !(out.includes('[orchestrator: cut ') && out.includes('LAST-LINE-MARK'))) {
        err('hooks/trim-output.mjs', 'smoke "trim large": expected cut marker and LAST-LINE-MARK in output');
      }
    }

    // guard-edit: transcript over 512 KB whose off command is outside the window; full-file fallback must still see off
    const offLine = JSON.stringify({ type: 'user', message: { content: '<command-message>orchestrator:off</command-message>\n<command-name>/orchestrator:off</command-name>' } });
    const filler = JSON.stringify({ type: 'user', message: { content: 'f'.repeat(1000) } });
    const bigTranscript = path.join(tmp, 'big-off.jsonl');
    fs.writeFileSync(bigTranscript, offLine + '\n' + Array.from({ length: 700 }, () => filler + '\n').join(''));
    const g = runHook('guard-edit.mjs', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: path.join(root, 'agents', 'x.md') },
      transcript_path: bigTranscript,
      cwd: root,
    });
    if (g && g.stdout.trim() !== '') err('hooks/guard-edit.mjs', 'smoke "guard large transcript off": expected empty stdout');

    // guard-edit: >16 MB transcript with the off line at the very start must still be seen (chunked backward scan)
    const hugeTranscript = path.join(tmp, 'huge-off.jsonl');
    const bigFiller = filler + '\n';
    fs.writeFileSync(hugeTranscript, offLine + '\n' + bigFiller.repeat(Math.ceil((17 * 1024 * 1024) / bigFiller.length)));
    const gh = runHook('guard-edit.mjs', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: path.join(root, 'agents', 'x.md') },
      transcript_path: hugeTranscript,
      cwd: root,
    });
    if (gh && gh.stdout.trim() !== '') err('hooks/guard-edit.mjs', 'smoke "guard >16 MB transcript off at start": expected empty stdout');
    try { fs.rmSync(hugeTranscript, { force: true }); } catch { /* ignore */ }

    // guard-edit: >512 KB transcript with no mode marker in the window must not throw; no marker at all means not off, so deny
    const midTranscript = path.join(tmp, 'mid-none.jsonl');
    fs.writeFileSync(midTranscript, Array.from({ length: 1000 }, () => filler + '\n').join(''));
    const gm = runHook('guard-edit.mjs', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: path.join(root, 'agents', 'x.md') },
      transcript_path: midTranscript,
      cwd: root,
    });
    if (gm && !gm.stdout.includes('"permissionDecision":"deny"')) err('hooks/guard-edit.mjs', 'smoke "guard 1 MB transcript no marker": expected deny');
    try { fs.rmSync(midTranscript, { force: true }); } catch { /* ignore */ }

    // guard-edit: >512 KB transcript whose only marker is orchestrator:on at the start must deny (chunked scan finds on, not off)
    const onLine = JSON.stringify({ type: 'user', message: { content: '<command-message>orchestrator:on</command-message>\n<command-name>/orchestrator:on</command-name>' } });
    const onTranscript = path.join(tmp, 'mid-on.jsonl');
    fs.writeFileSync(onTranscript, onLine + '\n' + Array.from({ length: 1000 }, () => filler + '\n').join(''));
    const go = runHook('guard-edit.mjs', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: path.join(root, 'agents', 'x.md') },
      transcript_path: onTranscript,
      cwd: root,
    });
    if (go && !go.stdout.includes('"permissionDecision":"deny"')) err('hooks/guard-edit.mjs', 'smoke "guard 1 MB transcript on at start": expected deny');
    try { fs.rmSync(onTranscript, { force: true }); } catch { /* ignore */ }

    // long-session: over 1 MB, usage at head and tail only, filler in the middle forces head/tail windows
    const usage = (cacheRead) => JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 10, cache_read_input_tokens: cacheRead } } });
    const longPath = path.join(tmp, 'long-large.jsonl');
    fs.writeFileSync(longPath, usage(1000) + '\n' + 'y'.repeat(2.5 * 1024 * 1024) + '\n' + usage(131000) + '\n');
    const rl = runHook('long-session.mjs', { hook_event_name: 'UserPromptSubmit', session_id: sid, transcript_path: longPath, cwd: root }, { ORCH_LONG: '', ORCH_LONG_DELEGATIONS: '', ORCH_LONG_BYTES: '999999999', ORCH_LONG_TOKENS: '', ORCH_LONG_REPEAT: '' });
    if (rl && (!rl.stdout.includes('systemMessage') || !rl.stdout.includes('+130k'))) err('hooks/long-session.mjs', 'smoke "long large head/tail": expected systemMessage with "+130k" in stdout');

    // long-session cold start: no cache over 4 MB counts only the tail; 40 head delegations are skipped, 3 tail delegations count
    const coldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-cold-state-'));
    const coldPath = path.join(tmp, 'cold-deleg.jsonl');
    const deleg = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', input: { subagent_type: 'haiku-coder' } }] } });
    try {
      fs.writeFileSync(coldPath, Array(40).fill(deleg).join('\n') + '\n' + 'z'.repeat(4.5 * 1024 * 1024) + '\n' + Array(3).fill(deleg).join('\n') + '\n');
      const coldEnv = { ORCH_STATE_DIR: coldDir, ORCH_LONG: '', ORCH_LONG_BYTES: '999999999', ORCH_LONG_TOKENS: '', ORCH_LONG_REPEAT: '' };
      const coldInput = { hook_event_name: 'UserPromptSubmit', session_id: `${sid}-cold`, transcript_path: coldPath, cwd: root };
      const rc = runHook('long-session.mjs', coldInput, { ...coldEnv, ORCH_LONG_DELEGATIONS: '4' });
      if (rc && rc.stdout.trim() !== '') err('hooks/long-session.mjs', 'smoke "long cold tail": expected only the tail to count (3 < 4), so no warning');
      const rc2 = runHook('long-session.mjs', coldInput, { ...coldEnv, ORCH_LONG_DELEGATIONS: '3' });
      if (rc2 && !rc2.stdout.includes('systemMessage')) err('hooks/long-session.mjs', 'smoke "long cold tail cached": expected systemMessage at 3 tail delegations');
    } finally {
      rmQuiet(coldDir, { recursive: true });
    }
  } finally {
    rmQuiet(tmp, { recursive: true });
    rmQuiet(path.join(os.tmpdir(), `orchestrator-long-${sid}`));
    rmQuiet(path.join(os.tmpdir(), `orchestrator-long-${sid}.count`));
  }
}

// 8a3. Store key: session-info.mjs and the bash/PowerShell lines in learn/reference.md must derive the same key
{
  const refPath = 'skills/learn/reference.md';
  const refText = exists(path.join(root, refPath)) ? readText(path.join(root, refPath)) : null;
  if (refText === null) {
    err(refPath, 'missing, cannot check store key');
  } else {
    for (const pattern of ['tr A-Z a-z', "sed 's/[^a-z0-9][^a-z0-9]*/-/g'", 'tail -c 80', 'ToLower()', "-replace '[^a-z0-9]+','-'", 'Substring($k.Length - 80)', 'remote.origin.url']) {
      if (!refText.includes(pattern)) err(refPath, `store key pattern missing: ${pattern}`);
    }
  }
  const siPath = 'hooks/lib.mjs'; // storeInfo (shared by session-info, ledger, trim-output)
  if (exists(path.join(root, siPath))) {
    if (!readText(path.join(root, siPath)).includes(".toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(-80)")) {
      err(siPath, 'store key pattern missing: .toLowerCase().replace(/[^a-z0-9]+/g, \'-\').slice(-80)');
    }
  } else {
    err(siPath, 'missing, cannot check store key');
  }

  // run the bash store command and session-info.mjs in the same fresh non-git dir; both must print the same path
  if (refText !== null && process.platform !== 'win32' && spawnSync('bash', ['--version']).status === 0) {
    const sdir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-key-cwd-')));
    const shome = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-key-home-')));
    try {
      const fence = refText.indexOf('```bash', refText.indexOf('## Store command'));
      const bodyStart = refText.indexOf('\n', fence) + 1;
      const bodyEnd = refText.indexOf('```', bodyStart);
      const cmd = refText.slice(bodyStart, bodyEnd).split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
      const env = { ...process.env, HOME: shome, USERPROFILE: shome };
      const b = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', cwd: sdir, env });
      const hook = sessionInfo(sdir, { HOME: shome, USERPROFILE: shome, ORCH_STALE_DAYS: '' }, true);
      const store = /Orchestrator store: (.*)/.exec(hook.stdout ?? '')?.[1]?.trim();
      const bashOut = (b.stdout ?? '').trim();
      if (!bashOut || !store || bashOut !== store) {
        err('skills/learn/reference.md', `store key smoke: bash "${bashOut}" vs session-info "${store ?? ''}"`);
      }
    } finally {
      rmQuiet(sdir, { recursive: true });
      rmQuiet(shome, { recursive: true });
    }
  }

  // on win32, run the PowerShell store command and session-info.mjs in the same fresh non-git dir; both must print the same path
  if (refText !== null && process.platform === 'win32') {
    const shell = winPs();
    if (shell) {
      const sdir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-key-cwd-')));
      const shome = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-key-home-')));
      try {
        const fence = refText.indexOf('```powershell', refText.indexOf('## Store command'));
        if (fence === -1) {
          err(refPath, 'store key: PowerShell block missing under ## Store command');
        } else {
          const bodyStart = refText.indexOf('\n', fence) + 1;
          const bodyEnd = refText.indexOf('```', bodyStart);
          const cmd = refText.slice(bodyStart, bodyEnd).split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
          const env = { ...process.env, HOME: shome, USERPROFILE: shome };
          const p = spawnSync(shell, ['-NoProfile', '-Command', cmd], { encoding: 'utf8', cwd: sdir, env, timeout: 30000 });
          const hook = sessionInfo(sdir, { HOME: shome, USERPROFILE: shome, ORCH_STALE_DAYS: '' }, true);
          const store = /Orchestrator store: (.*)/.exec(hook.stdout ?? '')?.[1]?.trim();
          const norm = (s) => s.trim().replace(/\\/g, '/').toLowerCase();
          const psOut = (p.stdout ?? '').trim();
          if (!psOut || !store || norm(psOut) !== norm(store)) {
            err('skills/learn/reference.md', `store key smoke: powershell "${psOut}" vs session-info "${store ?? ''}"${p.error ? ' (' + p.error.code + ')' : ''}`);
          }
        }
      } finally {
        rmQuiet(sdir, { recursive: true });
        rmQuiet(shome, { recursive: true });
      }
    }
  }
}

// 8a4. Store key from repo identity (IC-035): remote URL key shared by clones, credentials never in the key, old path key kept when it exists
if (spawnSync('git', ['--version']).status === 0) {
  const refPath = 'skills/learn/reference.md';
  const refText = exists(path.join(root, refPath)) ? readText(path.join(root, refPath)) : '';
  const block = (lang) => {
    const fence = refText.indexOf('```' + lang, refText.indexOf('## Store command'));
    if (fence === -1) return null;
    const bodyStart = refText.indexOf('\n', fence) + 1;
    return refText.slice(bodyStart, refText.indexOf('```', bodyStart)).split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  };
  const psShell = winPs();
  const bashOk = process.platform !== 'win32' && spawnSync('bash', ['--version']).status === 0;
  const fwdSlash = (p) => p.split(path.sep).join('/');
  const shome = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-rkey-home-')));
  const dirs = [];
  const mkRepo = (remote) => {
    const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-rkey-repo-')));
    dirs.push(d);
    const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_')));
    const gi = spawnSync('git', ['init', '-q'], { cwd: d, env: cleanEnv, encoding: 'utf8' });
    if (gi.status !== 0) err('hooks/session-info.mjs', `store key smoke: git init exited ${gi.status}: ${(gi.stderr ?? '').trim().slice(0, 200)}`);
    if (remote) {
      const ra = spawnSync('git', ['remote', 'add', 'origin', remote], { cwd: d, env: cleanEnv, encoding: 'utf8' });
      if (ra.status !== 0) err('hooks/session-info.mjs', `store key smoke: git remote add exited ${ra.status}: ${(ra.stderr ?? '').trim().slice(0, 200)}`);
    }
    return d;
  };
  const base = fwdSlash(shome) + '/.claude/orchestrator/';
  const norm = (s) => s.trim().split(path.sep).join('/').toLowerCase();
  const psQueue = [];
  const check = (name, dir, want) => {
    const hook = sessionInfo(dir, { HOME: shome, USERPROFILE: shome, ORCH_STALE_DAYS: '' }, true);
    const out = hook.stdout ?? '';
    const store = /Orchestrator store: (.*)/.exec(out)?.[1]?.trim();
    if (!store || norm(store) !== norm(want)) err('hooks/session-info.mjs', `store key smoke "${name}": got "${store ?? ''}", expected "${want}"`);
    if (/secret|user:/i.test(out)) err('hooks/session-info.mjs', `store key smoke "${name}": credentials leaked into output`);
    const env = { ...process.env, HOME: shome, USERPROFILE: shome };
    if (bashOk && block('bash')) {
      const b = spawnSync('bash', ['-c', block('bash')], { encoding: 'utf8', cwd: dir, env });
      if (norm(b.stdout ?? '') !== norm(want)) err(refPath, `store key smoke "${name}": bash "${(b.stdout ?? '').trim()}" vs "${want}"`);
    }
    if (psShell && block('powershell')) psQueue.push({ name, dir, want });
  };
  try {
    check('https with credentials', mkRepo('https://user:secret@GitHub.com/Foo/Bar.git'), base + 'github-com-foo-bar');
    check('scp style, second clone', mkRepo('git@github.com:foo/bar.git'), base + 'github-com-foo-bar');
    check('ssh url with port and trailing slash', mkRepo('ssh://git@GitHub.com:22/Foo/Bar/'), base + 'github-com-22-foo-bar');
    const legacy = mkRepo('https://example.com/legacy/proj.git');
    const oldKey = pathKey(fwdSlash(legacy));
    fs.mkdirSync(path.join(shome, '.claude', 'orchestrator', oldKey), { recursive: true });
    fs.mkdirSync(path.join(shome, '.claude', 'orchestrator', 'example-com-legacy-proj'), { recursive: true });
    check('path dir wins when remote dir also exists', legacy, base + oldKey);
    const legacy5 = mkRepo('https://example.com/legacy/proj5.git');
    fs.mkdirSync(path.join(shome, '.claude', 'orchestrator', pathKey(fwdSlash(legacy5))), { recursive: true });
    check('old path dir kept', legacy5, base + pathKey(fwdSlash(legacy5)));
    check('no remote uses path key', mkRepo(null), base + pathKey(fwdSlash(dirs[dirs.length - 1])));
    if (psQueue.length) {
      const script = psQueue.map((q) => `Set-Location -LiteralPath '${q.dir.replace(/'/g, "''")}'; & { ${block('powershell')} }; '---ORCH---'`).join('\n');
      const p = spawnSync(psShell, ['-NoProfile', '-Command', script], { encoding: 'utf8', env: { ...process.env, HOME: shome, USERPROFILE: shome }, timeout: 30000 });
      const parts = (p.stdout ?? '').split('---ORCH---');
      if (p.status !== 0 || parts.length !== psQueue.length + 1) {
        err(refPath, `store key smoke: one PowerShell run for ${psQueue.length} cases exited ${p.status} with ${parts.length - 1} results${p.error ? ' (' + p.error.code + ')' : ''}`);
      } else {
        psQueue.forEach((q, i) => { if (norm(parts[i]) !== norm(q.want)) err(refPath, `store key smoke "${q.name}": powershell "${parts[i].trim()}" vs "${q.want}"`); });
      }
    }
  } finally {
    for (const d of dirs) rmQuiet(d, { recursive: true });
    rmQuiet(shome, { recursive: true });
  }
}

// IC-182: sanitizeSid (hooks/lib.mjs): keeps [A-Za-z0-9_-] only, then caps the length (default 80)
{
  const sidLibUrl = pathToFileURL(path.join(root, 'hooks', 'lib.mjs')).href;
  const sid = (expr) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import * as l from ${JSON.stringify(sidLibUrl)}; console.log(JSON.stringify(${expr}));`], { encoding: 'utf8' });
    return r.status === 0 ? JSON.parse(r.stdout) : 'CHILD_FAILED';
  };
  if (sid('l.sanitizeSid("abc-DEF_123")') !== 'abc-DEF_123') err('hooks/lib.mjs', 'smoke "sanitizeSid keeps word chars": expected abc-DEF_123');
  if (sid('l.sanitizeSid("a b/c.d:e!f")') !== 'abcdef') err('hooks/lib.mjs', 'smoke "sanitizeSid strips other chars": expected abcdef');
  if (sid('l.sanitizeSid("x".repeat(100))') !== 'x'.repeat(80)) err('hooks/lib.mjs', 'smoke "sanitizeSid default cap": expected 80 x');
  if (sid('l.sanitizeSid("a".repeat(79) + "!" + "b".repeat(5))') !== 'a'.repeat(79) + 'b') err('hooks/lib.mjs', 'smoke "sanitizeSid cap after strip": expected 79 a then b');
  if (sid('l.sanitizeSid("abc", 2)') !== 'ab') err('hooks/lib.mjs', 'smoke "sanitizeSid explicit cap": expected ab');
  for (const expr of ['""', '"!@#$"', 'undefined', 'null']) {
    if (sid(`l.sanitizeSid(${expr})`) !== '') err('hooks/lib.mjs', `smoke "sanitizeSid empty result ${expr}": expected empty string`);
  }
}
// IC-139: store-path cache (cachedStoreFor, storeCacheFile)
{
  const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-sc-state-'));
  const cwdA = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-sc-a-'));
  const cwdB = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-sc-b-'));
  try {
    // hooks/lib.mjs is ESM with no top-level await here: each call runs in a child with ORCH_STATE_DIR set to the temp dir
    const libUrl = pathToFileURL(path.join(root, 'hooks', 'lib.mjs')).href;
    const lib = (expr) => {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import * as l from ${JSON.stringify(libUrl)}; console.log(JSON.stringify(${expr}));`], { encoding: 'utf8', env: { ...process.env, ORCH_STATE_DIR: sdir } });
      if (r.status !== 0) return 'CHILD_FAILED';
      return JSON.parse(r.stdout);
    };
    const want = (cwd) => lib(`l.storeFor(${JSON.stringify(cwd)})`);
    const cached = (cwd, sid) => lib(`l.cachedStoreFor(${JSON.stringify(cwd)}, ${JSON.stringify(sid)})`);
    const cacheFile = path.join(sdir, 'orchestrator-store-smoke-cache.json');
    const readCache = () => JSON.parse(fs.readFileSync(cacheFile, 'utf8'));

    // 1. empty or missing session id: no cache file, plain storeFor
    if (lib('l.storeCacheFile("")') !== null || lib('l.storeCacheFile(undefined)') !== null) {
      err('hooks/lib.mjs', 'smoke "store cache empty id": expected storeCacheFile to return null for "" and undefined');
    }
    if (cached(cwdA, '') !== want(cwdA)) err('hooks/lib.mjs', 'smoke "store cache empty id": expected cachedStoreFor(cwd, "") to equal storeFor(cwd)');
    if (fs.readdirSync(sdir).some((f) => f.startsWith('orchestrator-store-'))) err('hooks/lib.mjs', 'smoke "store cache empty id": expected no orchestrator-store-*.json file');

    // 2. miss then hit
    if (cached(cwdA, 'smoke-cache') !== want(cwdA)) err('hooks/lib.mjs', 'smoke "store cache miss": expected cachedStoreFor to equal storeFor(cwd)');
    if (!fs.existsSync(cacheFile) || readCache().cwd !== cwdA) err('hooks/lib.mjs', 'smoke "store cache miss": expected cache file with cwd of the first call');
    fs.writeFileSync(cacheFile, JSON.stringify({ cwd: cwdA, store: 'SENTINEL' }));
    if (cached(cwdA, 'smoke-cache') !== 'SENTINEL') err('hooks/lib.mjs', 'smoke "store cache hit": expected the cached store for the same cwd');

    // 3. other cwd ignores the cache and rewrites it
    if (cached(cwdB, 'smoke-cache') !== want(cwdB)) err('hooks/lib.mjs', 'smoke "store cache other cwd": expected storeFor(other cwd), not the cached store');
    if (!fs.existsSync(cacheFile) || readCache().cwd !== cwdB) err('hooks/lib.mjs', 'smoke "store cache other cwd": expected cache file rewritten with the other cwd');

    // 4. corrupt cache falls back to storeFor
    fs.writeFileSync(cacheFile, 'not json');
    if (cached(cwdA, 'smoke-cache') !== want(cwdA)) err('hooks/lib.mjs', 'smoke "store cache corrupt": expected storeFor(cwd) when the cache file is not JSON');
  } finally {
    fs.rmSync(sdir, { recursive: true, force: true });
    fs.rmSync(cwdA, { recursive: true, force: true });
    fs.rmSync(cwdB, { recursive: true, force: true });
  }
}
}
