# PRD: improvement cycle 021 picks (IC-248 .. IC-255)

Branch `improve/cycle-021` (from 74abfd8). One commit per item, message `improve(<dimension>): <title> (IC-NNN)`. Verify for every item: `node scripts/validate.mjs` prints `OK: 10 skills, 4 agents, version 1.16.0` (no version bump in this cycle). Every new smoke must fail with the fix reverted (revert, run, restore) and every allow/no-op smoke is paired with a deny/positive case on the same code path. Never `git checkout`, `restore` or `stash` in the repo. Never commit `.gitignore` or `docs/improvement/`.

## Goal
Fix five P1 findings and three P2 picks from cycle 021 without changing behaviour that users rely on.

## Non-goals
No version bump, no CHANGELOG entry (done at release). No change to `scripts/budget.mjs` (stays Claude-only). No change to Codex sandbox flags. No new config keys.

## Tasks

### T1 IC-248 (Performance) session-info uses the per-session store cache
Files: hooks/session-info.mjs, hooks/lib.mjs (only if a helper is added), scripts/validate/hooks-smoke.mjs.
- In `run(input)` (hooks/session-info.mjs:53-59): before calling `storeInfo(cwd)`, read `storeCacheFile(input?.session_id)`; when it parses and `c.cwd === cwd`, `typeof c.store === 'string' && c.store !== ''` and `typeof c.main === 'string' && c.main !== ''`, use `{ main: c.main, store: c.store }` and skip git. Otherwise call `storeInfo(cwd)` and write `{ cwd, store, main }` (adds `main`; `cachedStoreFor` in lib.mjs ignores extra fields, so it stays compatible).
- Any read/parse error falls back to `storeInfo` (fail open, `dbg` in the catch like the rest of the file).
- Smoke: write a cache file for session id X with cwd = the repo root and a fake store `<tmp>/fake-store` plus `main`, run session-info with that session id and cwd, expect `Orchestrator store: <fake-store>` in stdout. Paired: same cache file but a different cwd -> output names the real computed store, not the fake one. Use a private `ORCH_STATE_DIR` from `fs.mkdtempSync`.

### T2 IC-249 (DX) rules.md stops hardcoding long-session thresholds
File: hooks/rules.md line 12 (and any validator expectation of that text).
- Replace `Long session (context +120k tokens, ~30 delegations, or after compaction)` with `Long session (the long-session hook warns, or after compaction)`. Keep the rest of the line unchanged.
- If a validator check or another file quotes the old text (grep `+120k tokens, ~30 delegations` over the repo excluding docs/improvement, docs/prd and .claude/worktrees), update it to match; README may keep documenting the defaults next to the env variable names.

### T3 IC-251 (DX) eval-select sees both sides of a rename
Files: scripts/eval-select.mjs:36, scripts/validate/scripts-smoke.mjs.
- Add `'--no-renames'` to the `git diff` args (before `'--name-only'`).
- Smoke in a temp git repo (pattern of the existing --base smokes): commit a file under a mapped prefix (e.g. `skills/on/SKILL.md`), then `git mv` it to an unmapped path outside `skills/`, `agents/`, `scripts/` and `hooks/` that is not in NO_EVAL (e.g. `docs/moved.md`; a path under those prefixes runs all cases, see scripts/eval-select.mjs:64,79, and would pass without the fix) and commit; `--base <first commit>` must not output skip=true and must select the case mapped to the old path. Paired: a commit that only touches a NO_EVAL path still gives skip=true.

### T4 IC-250 (Security) Maestro workers get a filtered environment
Files: scripts/maestro-run.mjs (runSync :66-72, runWorker :75-83), scripts/maestro/lib.mjs (new exported pure helper), scripts/validate/maestro-smoke.mjs.
- Add `export function workerEnv(env, worker)` in scripts/maestro/lib.mjs (`worker` is `'codex'` or `'gemini'`): returns a copy of `env` without variables whose NAME matches `/(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|ACCESS_KEY|API_KEY|APIKEY)/i` or starts with `ANTHROPIC_`, `AWS_`, `AZURE_`, `GITHUB_`, `GH_`, `NPM_`, `CLAUDE_CODE_`. Provider prefixes: for `'codex'` keep `OPENAI_` and `CODEX_` and remove `GEMINI_` and `GOOGLE_`; for `'gemini'` keep `GEMINI_` and `GOOGLE_` and remove `OPENAI_` and `CODEX_`. Always keep `PATH`, `Path`, `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `TMPDIR`, `SystemRoot`, `ComSpec`, `PATHEXT`. Denylist by name, not an allowlist, so login/config lookup of the CLIs keeps working on all OSes.
- Every worker spawn passes the env for its worker: runSync and runWorker get the worker name from their call sites (codex: about :216, :218, :378; gemini: about :179, :230, :575; confirm by reading). Non-worker spawns (git, taskkill) keep `process.env`.
- Smoke (pure function, no spawn): for both workers `GITHUB_TOKEN`, `ANTHROPIC_API_KEY`, `AWS_SECRET_ACCESS_KEY`, `MY_SECRET` removed and `PATH`, `HOME`, `LANG`, `MAESTRO_CODEX_BIN` kept; codex keeps `OPENAI_API_KEY`, `CODEX_HOME` and drops `GEMINI_API_KEY`; gemini keeps `GEMINI_API_KEY`, `GOOGLE_CLOUD_PROJECT` and drops `OPENAI_API_KEY`. Plus one check that the fake-worker smoke still passes (existing smokes use MAESTRO_*_BIN fakes; `MAESTRO_` vars must survive: they do not match the deny patterns, assert it).

### T5 IC-252 (Performance) Maestro review checks secrets and size before reading
Files: scripts/maestro-run.mjs (file-args loop :498-510, untracked loop :534-542), scripts/validate/maestro-smoke.mjs.
- File args: after the path checks, if `isSecretPath(display)` push it to `extraSkipped` and `continue` without reading. Then if `statSync(real).size` alone exceeds `gcfg.maxPromptKB * 1024` end `FAIL` with `prompt too large: <file>` before reading. No running total: the combined size is decided by `buildReviewPrompt` and T6.
- Untracked loop: skip secret paths into `extraSkipped` before reading; skip (into `extraSkipped`) files whose size exceeds `gcfg.maxPromptKB * 1024`.
- `buildReviewPrompt` keeps its final check (unchanged).
- Smoke: a named `.env` with BINARY content (today it fails with `binary file` at maestro-run.mjs:506, because it is read before the secret check) must pass with `.env` in `skipped`; a named file larger than the cap fails with `prompt too large` (paired: a small file passes).

### T6 IC-254 (New features) Oversized review falls back to diff-only
Files: scripts/maestro-run.mjs (around :544-551), skills/maestro/workers.md, skills/maestro/SKILL.md, scripts/validate/maestro-smoke.mjs.
- When `buildReviewPrompt` throws and `e.message === 'prompt too large'`, the diff string is not empty (`diff !== ''`) and `fileBlocks` is not empty: rebuild once with `files: []` (diff only), set `sum.reduced = 'diff-only'`, and add every dropped file path (named and untracked, which are not in the diff) to the summary `skipped` list. Still too large, or empty diff -> `FAIL` `prompt too large` as today.
- workers.md: add a row or note: FAIL with `prompt too large` is not retried at the same size; split the review into several runs (fewer files or a narrower `--diff` path) before the `orchestrator:on` ladder.
- SKILL.md review step: one short sentence naming the diff-only fallback (`reduced: diff-only` in the summary).
- Smoke: files + diff over the cap with a diff alone under it -> PASS path reached with `reduced: diff-only`, no file bodies in prompt.txt, and an untracked file listed in `skipped`; paired: diff alone over the cap -> FAIL `prompt too large`.

### T7 IC-253 (New features) Maestro token totals in status
Files: scripts/maestro-run.mjs (cmdStatus :244-255), skills/status/SKILL.md, skills/maestro/SKILL.md, scripts/validate/maestro-smoke.mjs.
- The worker of a run is `summary.cmd` (`'codex'` or `'gemini'`, maestro-run.mjs:313, :455).
- `cmdStatus` also reads every `runs/*/summary.json` (not only the last 5) and emits `totals: { codex: { runs, input, output }, gemini: { runs, input, output }, since: <oldest runId or ''> }` from `summary.tokens`; unreadable summaries are skipped.
- skills/status/SKILL.md: add one row/line: when Maestro is installed, show `Maestro: codex <runs> runs (<input>k in / <output>k out) · gemini ...` from `maestro-run.mjs status` totals; omit when there are no runs.
- skills/maestro/SKILL.md section 6: the Quota line takes its token numbers from `status` totals.
- `scripts/budget.mjs` is not changed (Claude agents only).
- Smoke: two fake summaries (codex 100/10, gemini 50/5) -> totals match; no runs dir -> totals zero.

### T8 IC-255 (Security) Codex worktree hides tracked secret files
Files: scripts/maestro-run.mjs (cmdCodex after `worktree add` :334-336 and before the changed-file check :410-418), README.md:97, skills/maestro/workers.md:49, scripts/validate/maestro-smoke.mjs.
- After `git worktree add`, list `git -C <wt> ls-files -z`; for each path with `isSecretPath(p)` that is NOT in `--files`, delete the file from the worktree (fs `rmSync`, worktree only) and record it in `sum.hidden`.
- After the worker finishes and before computing changed files, restore the hidden paths in the worktree with `git -C <wt> --literal-pathspecs checkout --pathspec-from-file=- --pathspec-file-nul` (paths NUL-joined on stdin, so long lists stay under the Windows argument limit; worktree only, never the main tree), so they never count as changes or enter the patch.
- A secret path that the brief names in `--files` is left in place (the user asked for it).
- README.md:97 and workers.md:49: replace "Codex sees every tracked file, including tracked secrets. Secret-path skipping applies to Gemini only." with an honest line: tracked files with secret-style names are removed from Codex's working copy unless named in `--files`; this only prevents accidental reading, not a boundary: the files stay in git history (`git show <commit>:.env` works in the worktree) and the main checkout is readable on disk, so keep real secrets out of git.
- Smoke with the fake codex worker: a tracked `.env` is absent while the fake worker runs (fake worker records whether it exists) and present again afterwards; status PASS and `.env` not in the patch. Paired: `.env` in `--files` -> present during the run.

## Order and owners
1. haiku-coder: T1, T2, T3 (edit, verify and commit item N before item N+1).
2. sonnet-dev: T4, T5, T6, T7, T8 in that order (same rule; shared file scripts/maestro-run.mjs).

## Acceptance
- `node scripts/validate.mjs` OK after every item; 8 commits on the branch, each touching only its listed files.
- Each new smoke fails with its fix reverted.

## Risks
- T4 denylist may drop a variable a worker CLI needs for login (unlikely: logins live in files under HOME/APPDATA, which are kept). Mitigation: provider prefixes kept. Name matching also misses secrets under other names or inside values (e.g. `DATABASE_URL` with credentials, `SSH_AUTH_SOCK`); it narrows exposure, it does not remove it.
- T8 restore must not touch the main tree; all git calls use the worktree path.
- T5/T6 change FAIL wording; skills that parse `prompt too large` still match (prefix kept).

## Assumptions
- `isSecretPath` is the single secret-name rule for Gemini and Codex.
- `summary.tokens` is filled for both workers (maestro-run.mjs:389, :590).
