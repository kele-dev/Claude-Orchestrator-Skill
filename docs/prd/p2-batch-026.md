# PRD: P2 batch 026 (IC-143, IC-131, IC-206)

Branch: improve/p2-batch-026 (cut from improve/p2-batch-025, unpushed). One commit per item, then one backlog-status commit. Re-validated against the code on 2026-12-04.

## Goal
Fix three P2 backlog items: the ledger stale-lock race, the APPLY recipe carried on every haiku-coder delegation, and the missing English/Indonesian README parity check.

## Non-goals
No change to the delegations.jsonl line format, the LEDGER stats output, LOCK_WAIT_MS (500) or LOCK_STALE_MS (5000). No change to what APPLY does. No full translation of the English README.

## Tasks

### T1 IC-143: ledger stale-lock takeover never removes a fresh lock
File: hooks/ledger.mjs (takeLock ~55-76, record ~95-110). Problem: two writers both see a stale lock; A unlinks it and creates a fresh one; B then unlinks A's fresh lock and creates its own; both "hold" it, and a capFile rewrite by one can drop the other's append.
Design (token ownership + atomic takeover):
- Each run makes a token `${process.pid}.${randomBytes(6).toString('hex')}` (import randomBytes from node:crypto). takeLock(lock, token) writes the token with flag 'wx' and returns true/false as now.
- Stale takeover: on EEXIST, read the lock content `seen` (readFileSync utf8) and stat it. If older than LOCK_STALE_MS: `renameSync(lock, moved)` with `moved = lock + '.' + token + '.stale'` (rename is atomic: only one taker moves a given file). Then read `moved` and stat it: it is the stale lock only if its content === `seen` AND `statSync(moved).mtimeMs` is still older than LOCK_STALE_MS (an empty fresh lock of a writer that has not written yet also matches `seen === ''`, so the mtime check is required). Stale: unlink `moved` and retry wx. Otherwise we moved a fresh lock of another writer: put it back with `linkSync(moved, lock)` (ignore EEXIST: a third writer already holds the name), unlink `moved`, then fall through to the wait/deadline logic.
- Error handling: ENOENT from read/stat/rename (the lock vanished) -> retry wx. Any other error from read, stat, rename, read of `moved`, link or unlink (EPERM, EBUSY, EACCES on win32; EPERM from link on FAT) -> `dbg(e)` and fall through to the wait/deadline logic, never retry at once.
- Deadline: every retry path checks `Date.now() >= deadline` first (return false), so the loop cannot spin without sleeping.
- Owner check before the cap: in record, `if (held && ownsLock(lock, token)) capFile(file);` where ownsLock reads the lock and compares to the token (false on any error). Append always happens (never drop the record), as now.
- Release: unlink the lock only when ownsLock(lock, token) is true.
- Comments: update the comment above the lock code to describe token ownership and the rename-based takeover.
Tests: scripts/validate/hooks-smoke.mjs ledger block (~507-560), same temp HOME/cwd helpers:
  (a) extend the existing stale-lock test (hooks-smoke.mjs ~551-557): also expect no `delegations.lock.*.stale` file left in the store dir.
  (b) fresh lock of another writer: write `delegations.lock` with content `other-token` (fresh mtime); run the hook; expect the line appended (lock wait times out after ~500 ms) and the lock file still present with content `other-token` (not removed, not replaced). Remove it afterwards.
  (c) race (probabilistic, say so in the comment): spawnSync a `node --input-type=module -e` driver (pattern of hooks-smoke.mjs ~160 / scripts-smoke) that starts 6 ledger hooks concurrently with async `spawn` (same temp HOME/cwd env, distinct agent_id each, haiku-coder SUCCESS payload) against a stale lock (mtime 60 s back) and a delegations.jsonl just over 256 KB (so each holder caps), waits for all to exit, then the test expects all 6 agent_ids present in the ledger, no `delegations.lock` and no `.stale` file left.
Verify: `node scripts/validate.mjs --only hooks-smoke 2>&1 | tail -n 5`.

### T2 IC-131: APPLY recipe moves from haiku-coder.md to the team skill
Files: agents/haiku-coder.md:25, skills/team/SKILL.md:47.
- agents/haiku-coder.md:25 -> `- APPLY: run the git recipe the brief gives, from the main tree root; never commit; report conflicts.`
- skills/team/SKILL.md:47: after "`TYPE: APPLY` (owned files, worktree path from the lane's report)" add: ", and the brief carries the recipe: `git -C <wt> add -N -- <owned files>`, then `git -C <wt> diff --binary HEAD -- <owned files> | git apply`; only if that succeeded, `git worktree remove --force <wt>`; then `git status --porcelain` must show only owned files changed" before "comes before the union check". Keep the rest of the line.
- Check skills/autopilot and skills/maestro for an APPLY use (`grep -rn "APPLY" skills agents`); if one exists, give it the same recipe text or a pointer to team/SKILL.md "isolate=worktree".
Verify: `node scripts/validate.mjs 2>&1 | tail -n 3` OK.

### T3 IC-206: README parity check for env vars, and the missing Indonesian lines
Files: scripts/validate/layout.mjs (next to check 6, ~line 126-137), README.md Ringkasan section (lines ~123-151).
- Validator: split README.md (LF-normalized) at the `## Ringkasan (Bahasa Indonesia)` heading and the next `## ` heading after it. Extract name sets from both parts with the same regexes `/ORCH_[A-Z][A-Z0-9_]*/g` and `/\/orchestrator:[a-z][a-z0-9-]*/g`, and report English names missing from the Ringkasan set (set comparison, never `includes()`: ORCH_LONG must not match inside ORCH_LONG_REPEAT). For each: `err('README.md', 'Ringkasan misses <name> (English README mentions it)')`. A missing Ringkasan heading returns `['## Ringkasan (Bahasa Indonesia)']`.
- Placement: `readmeParity(text)` and its use go right after check 6 (layout.mjs ~126-137, inside the `else`); the smoke follows the helpGaps convention at layout.mjs ~211-216: `err('scripts/validate.mjs', \`smoke "readme parity": expected ["ORCH_FOO"], got ...\`)`.
- README Ringkasan: today the English part names ORCH_LONG, ORCH_LONG_REPEAT, ORCH_LONG_TOKENS, ORCH_LONG_BYTES, ORCH_LONG_DELEGATIONS, ORCH_NO_TRIM, ORCH_TRIM_TAIL, ORCH_TRIM_ERRORS, ORCH_STALE_DAYS and ORCH_STATE_DIR, and the Ringkasan names none. Add Indonesian bullets in the Ringkasan's existing bullet style (read the English lines that define each var, README.md ~59-90, and state the same facts and defaults; do not invent values): long-session warning vars together in one bullet, trim vars in one, ORCH_STALE_DAYS and ORCH_STATE_DIR in one.
- Negative test: in scripts/validate/layout.mjs keep the check a pure function `readmeParity(text)` returning the missing names, and add an in-memory test next to it: a text whose English part has `ORCH_FOO` and Ringkasan lacks it returns ['ORCH_FOO']; the real README returns [] (pure function over in-memory strings, never spawn validate.mjs).
Verify: `node scripts/validate.mjs 2>&1 | tail -n 3` OK.

### T4 backlog statuses
docs/improvement/BACKLOG.md: IC-143, IC-131, IC-206 -> done; `Last updated:` -> 2026-12-04 batch 026. CHANGELOG.md `### Unreleased` (English): one bullet each for T1, T2, T3. Commit docs/prd/p2-batch-026.md with it.

## Acceptance
- `node scripts/validate.mjs 2>&1 | tail -n 5` ends `OK: 10 skills, 4 agents, version 1.16.0`.
- T3 negative test fails if the check is removed; T1 (b) fails if a writer removes or replaces a fresh lock it does not own; T1 (c) catches lost lines from a double hold (probabilistic).

## Risks
- T1: the race between ownsLock's read and unlink at release remains (microseconds); the takeover window is closed for the two-writer case. A third concurrent writer during restore can still double-hold (needs three hooks within ms plus a stale lock): accepted.
- T1: linkSync needs hard-link support (NTFS and POSIX filesystems have it); on failure the moved fresh lock is lost and that holder still appends safely (owner check fails, so it skips the cap): fail-safe.
- T1: if B restores A's lock after A already finished (A skipped the unlink because it did not own the lock then), the restored lock stays until stale: for up to 5 s each hook waits 500 ms and appends without capping. Accepted.
- T2: a team APPLY brief written from an older team/SKILL.md would lack the recipe; haiku-coder then reports instead of guessing.
- T3: byte budget: only hooks/rules.md + skills/on/SKILL.md are budgeted; README is not.

## Assumptions
- No skill other than team uses APPLY (executor checks with grep).
