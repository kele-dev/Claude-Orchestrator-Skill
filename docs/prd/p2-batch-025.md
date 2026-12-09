# PRD: P2 batch 025 (IC-201, IC-146, IC-210, IC-120, IC-145)

Branch: improve/p2-batch-025 (cut from improve/p2-batch-024, unpushed). One commit per item, then one backlog-status commit.

## Goal
Fix five P2 backlog items, each re-validated against the code on 2026-12-03.

## Non-goals
No change to output formats other tools parse (`EVAL-COMPARE: ERROR ` prefix on stdout stays; scripts-smoke.mjs:507,540 depend on it). No new env vars. No CI workflow edits.

## Tasks

### T1 IC-201: eval-compare error messages say what is accepted
File: scripts/eval-compare.mjs (lines 61, 65, 67). Keep `fail()` and its `EVAL-COMPARE: ERROR ` stdout prefix (the backlog asked for an `eval-compare:` prefix; the existing prefix is already script-specific and parsed by tests, so the prefix part is closed as "kept by design").
- 61: `bad --threshold` -> `` `bad --threshold ${v ?? '(missing)'}: expected a non-negative number such as 15` ``
- 65: `missing value for --write` -> `missing value for --write: expected an output file path` (scripts-smoke.mjs:507 matches by prefix/includes? check `bad()` helper; update the expected string there if it is an exact match).
- 67: `` `unknown flag ${args[i]}` `` -> `` `unknown flag ${args[i]}: expected --threshold N, --write <file> or --strict` ``
Test: `bad()` matches by prefix (scripts-smoke.mjs:505), so :507 stays. Add next to it: `bad('eval-compare.mjs', ['x.json','--threshold','abc'], 'EVAL-COMPARE: ERROR bad --threshold abc: expected')` and `bad('eval-compare.mjs', ['x.json','--nope'], 'EVAL-COMPARE: ERROR unknown flag --nope: expected')`.
Verify: `node scripts/validate.mjs --only scripts-smoke 2>&1 | tail -n 5`.

### T2 IC-146: otel-export tool span with a result but no timestamp
File: scripts/otel-export.mjs. In the result loop (`results.set(b.tool_use_id, { end: toNs(o.timestamp), ... })`) use `end: t ?? last` where `t` is the entry's parsed timestamp already computed at the loop top and `last` is the last earlier timestamp (already updated). This matches header line 8. The span code already clamps end >= start (otel-export.mjs:131).
Test: scripts/validate/scripts-smoke.mjs section 8i: a NEW transcript file (leave the IC-109 assertions at :664-681 unchanged) with exactly: assistant tool_use id 'z' (name Bash) at 2026-01-01T00:00:01Z; assistant text entry at 00:00:05Z; user tool_result for 'z' with NO timestamp field; assistant text entry at 00:00:20Z. Expect the 'z' tool span endTimeUnixNano equals 00:00:05Z in ns (old code gives 00:00:20Z via otel-export.mjs:117).
Verify: `node scripts/validate.mjs --only scripts-smoke 2>&1 | tail -n 5`.

### T3 IC-210: writeAtomic temp name unique per call
File: hooks/lib.mjs:53-63. Temp name becomes `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp` (import `randomBytes` from `node:crypto`). Keep flag `wx`, rename, unlink-on-failure, boolean return. Update the comment above.
Test (same commit, required): scripts/validate/scripts-smoke.mjs:155-159 currently asserts a silent no-op when `${stale}.${pid}.tmp` exists; also fix the comment at :139 ("fails silently on a stale temp file" -> "is not blocked by a stale temp file"). Replace with: a stale `${stale}.${pid}.tmp` file present -> writeAtomic returns true (assert the return value), target content is `new`, and the stale file is left untouched (still exists). Keep the "no leftover temp" check at line 145 (it matches `atomic.txt.` prefix and `.tmp` suffix, still valid).
Verify: `node scripts/validate.mjs --only scripts-smoke 2>&1 | tail -n 5`.

### T4 IC-120: debug log does not follow symlinks and rotates at the cap
File: hooks/lib.mjs makeDbg (lines 9-22). New logic inside the existing try:
- Exact check (no existsSync, it follows links): `let st = null; try { st = lstatSync(file); } catch (e) { if (e.code !== 'ENOENT') return; } if (st && !st.isFile()) return;` (isFile() is false for a symlink, dangling or not).
- `const size = st ? st.size : 0;` If `size + line.length > DEBUG_LOG_MAX`: `renameSync(file, file + '.1')` (replaces an old .1), then append to the fresh file.
- Append with an fd: `openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600)`, writeSync, closeSync (import `constants` from node:fs; keep everything inside the existing try). Do not lstat-check `.1` (renameSync replaces a symlink at the destination name, it does not write through it).
- Update the comment (lines 10-11): "appends to <tmpdir>/orchestrator-debug.log; at 256 KB the file moves to orchestrator-debug.log.1 and a new one starts; a symlink at the log path is never written".
- Must not call stateDir() (stateDir logs through makeDbg: recursion).
Docs: README.md:85 "(stops at 256 KB)" -> "(at 256 KB it moves to `orchestrator-debug.log.1` and a new file starts)"; README.md:142 Indonesian "(berhenti di 256 KB)" -> "(di 256 KB dipindah ke `orchestrator-debug.log.1` lalu mulai file baru)". skills/help/SKILL.md:23 needs no change (no cap mentioned).
Test: scripts/validate/hooks-smoke.mjs after the IC-050 block (~line 403-411), each in its own fresh mkdtemp (not the IC-050 dtmp), env like IC-050 (`ORCH_DEBUG: '1', TMPDIR/TMP/TEMP: <dir>`): (a) pre-fill `orchestrator-debug.log` with `'x'.repeat(256 * 1024)`, run `rawHook('long-session.mjs', ...)`, assert `orchestrator-debug.log.1` size === 256*1024, the new log starts with `orchestrator long-session:` and does not include `'x'.repeat(8)`; (b) if `fs.symlinkSync` works (try/catch, skip silently on EPERM): log as a symlink to an existing victim file -> victim content unchanged; and a dangling symlink to a missing target -> target still absent. Remove the temp dirs.
Verify: `node scripts/validate.mjs --only hooks-smoke 2>&1 | tail -n 5`.

### T5 IC-145: trim-stats smoke leaves a store cache file in the real state dir
Cause: `runHook` passes `ORCH_STATE_DIR: os.tmpdir()` (scripts/validate/context.mjs:74), so the trim-stats block's runHook calls (hooks-smoke.mjs ~:59, :61, :121, :128, :139, :145; session ids smoke1, big, bigbad, edge, small) make cachedStoreFor write `orchestrator-store-<sid>.json` straight into `<tmpdir>`. Parallel validate removes its private tmpdir, but `ORCH_VALIDATE_SERIAL=1` and `--only` leave the files.
Fix: in that block create `const tstate = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-trimstat-state-'))`, add `ORCH_STATE_DIR: tstate` to `homeEnv` (~:54; runHook applies extraEnv last, so it overrides), and rmSync it in the block's finally (~:148-151).
Verify (Git Bash): `T=$(node -p "require('os').tmpdir()"); rm -f "$T"/orchestrator-store-{smoke1,big,bigbad,edge,small}.json; ORCH_VALIDATE_SERIAL=1 node scripts/validate.mjs 2>&1 | tail -n 3; ls "$T"/orchestrator-store-{smoke1,big,bigbad,edge,small}.json` -> all five "No such file".

### T6 backlog statuses
docs/improvement/BACKLOG.md: set IC-201, IC-146, IC-210, IC-120, IC-145 to `done`; append to IC-201 evidence "; batch 025: messages name accepted values, EVAL-COMPARE: ERROR prefix kept (parsed by tests)"; update the `Last updated:` line to 2026-12-03 batch 025. CHANGELOG.md Unreleased: one bullet per behaviour change (T1, T2, T3, T4).

## Acceptance
- `node scripts/validate.mjs 2>&1 | tail -n 5` ends `OK: 10 skills, 4 agents, version 1.16.0`.
- Each new test fails on the old code (reason it from the diff).

## Risks
- T4: rename on win32 fails if another process holds the log open; the catch swallows it (fail open). Acceptable.
- T3: a stale temp is now never cleaned; acceptable (temp dir, rare crash case).
- T4: win32 has no O_NOFOLLOW, so a link created between lstat and open is followed there (race, accepted). Two hooks rotating at once can push a small fresh log over a full .1 (accepted).
- Ordering: T1-T3 share scripts-smoke.mjs and T3-T4 share hooks/lib.mjs: run tasks strictly in order.

## Assumptions
- `bad()` helper in scripts-smoke matches by prefix; executor checks and adjusts line 507 if exact.
