# PRD: maestro sees untracked files, explains snapshot failures, splits cached tokens

## Goal
Fix three problems found in real maestro runs (microstock-superapp, 2026-12-03/04):
1. Codex worktree is created from `git stash create`, which drops untracked files. A chained task that edits a file created (but not committed) by an earlier task re-creates it from nothing, then `git apply` fails with "already exists in working directory" (status CONFLICT after 2.65M input tokens). Evidence: run `20261204-000448-codex-ember-fix1`, `patch.diff` has `new file mode` for 3 files that exist untracked in main.
2. `could not snapshot the working tree` gives no reason (run `20261204-000303-codex-ember-fix1`).
3. Token summaries hide the cache share: Codex `turn.completed.usage` has `cached_input_tokens` (2,568,192 of 2,654,355 in that run) and Gemini `result.usage` has `cache_read_tokens`; both are dropped.

## Non-goals
- No change to the Antigravity settings warnings (user decided: leave them).
- No change to gemini review input selection, quota ledger, or patch-mode checks.
- No retry loop for snapshot failures.

## Design (chosen: base commit that includes untracked files)
Alternatives rejected: (a) only a preflight that refuses untracked `--files`: still blind to untracked inputs and blocks normal chained work; (b) copy untracked files into the worktree after checkout: they would show up as Codex changes and enter the patch.

### T1. `scripts/maestro-run.mjs` (+ smoke)
- `snapshot(main)` keeps its `id` logic. On `stash create` failure return `{ base: '', id: '', error: <git stderr trimmed, first 300 chars> }`. Caller: `end('FAIL', 'could not snapshot the working tree: ' + snap.error)` (no trailing `: ` when error is empty).
- New `buildBase(main, snapBase, files, runDir)` called right after a good snapshot, before `worktree add`; the worktree is created from its result instead of `snap.base`, and every later use of `snap.base` (hidden-file restore, `diff --cached` checks, patch build, `rejectedPatchModes`) uses the new base.
  - Candidates: `git ls-files -o --exclude-standard -z` (untracked, not ignored) plus every `--files` path that exists as a regular file in main but is ignored (`git ls-files -o -i --exclude-standard -z -- <path>` or `check-ignore`).
  - Exclude, unless the path is named in `--files` (compare with `cmpKey`): `isSecretPath(p)` true, or file size > 5 MiB (`const UNTRACKED_MAX_BYTES = 5 * 1024 * 1024`). Excluded paths go to summary field `skippedUntracked` (sorted array; default `[]` in `base0`).
  - No candidates: return `snapBase` unchanged.
  - Else, with an absolute temp index `join(runDir, 'base.index')` via env `GIT_INDEX_FILE` (extend the `git()` helper with an optional `env` that is merged over `process.env`): `read-tree <snapBase>`; `--literal-pathspecs add -f --pathspec-from-file=- --pathspec-file-nul` with the candidate list on stdin; `write-tree`; then `-c user.name=maestro -c user.email=maestro@localhost commit-tree <tree> -p <snapBase> -m "maestro base"`. Delete the temp index file afterwards (also on failure). Any step failing -> `end('FAIL', 'could not build the worktree base: ' + stderr)` before Codex runs.
  - Review additions: candidates ending in `/` (nested repos) are never added, always go to `skippedUntracked`. Use `lstatSync`: only regular files are candidates; symlinks and other non-regular files go to `skippedUntracked` unless named in `--files`. "Exists as a regular file" everywhere means lstat. The ignored-file lookup uses `--literal-pathspecs`. Pass `-c core.safecrlf=false` to `add`.
  - Contract: `buildBase(...)` returns `{ base, skipped, error }`; the caller sets `sum.skippedUntracked = skipped` first, then calls `end()` on error. Delete the temp index inside `buildBase` before returning (`end()` exits via `process.exit`, so `finally` blocks do not run, maestro-run.mjs:352). `git` helper signature becomes `git(cwd, args, { input, buffer, env } = {})`.
- Preflight (fail closed, before Codex runs): for each `--files` path that exists as a regular file in main, it must appear in `git ls-tree -r -z --name-only <base>` (compare with `cmpKey`, so case-insensitive file systems work); otherwise `end('FAIL', 'files in --files are not visible to codex: ' + list.join(', '))`.
- The hidden-file loop already walks `git ls-files` in the worktree, so untracked secret files named in `--files` are present and others never enter the base.
- Applying: unchanged (`git apply` without `--index` patches untracked files in main as plain working-tree files). The main index must stay unchanged.

### T2. Cached tokens: `scripts/maestro/lib.mjs`, `scripts/maestro-run.mjs` (+ smoke)
- `sumUsage(input, output, cached)` returns `{ input, cached, output }` (each `|| 0`). `input` stays the total input as reported (cached included).
- `classifyCodex`: `cached = ev.usage.cached_input_tokens`. `classifyGemini`: `cached = usage.cache_read_tokens`.
- `base0.tokens` in both commands: `{ input: 0, cached: 0, output: 0 }`.
- `cmdStatus` totals: per worker `{ runs, input, cached, output }`; old summaries without `cached` add 0.

### T3. Docs
- `skills/maestro/SKILL.md:26`: replace the "Untracked files are invisible to Codex" bullet with: untracked files are copied into the Codex worktree base except secret-named or >5 MiB files not named in `--files` (listed in `skippedUntracked`); ignored files are visible only when named in `--files`.
- `skills/maestro/SKILL.md:45`: quota line example shows cached, e.g. `Quota: codex 2 runs (227k in, 220k cached) · gemini 3 of 100 runs today`.
- `CHANGELOG.md` "Unreleased" in both language sections (`## English` and `## Catatan rilis (Bahasa Indonesia)`): one Fixed line for T1 (incl. snapshot error detail), one Changed line for T2.

## Acceptance tests (scripts/validate/maestro-smoke.mjs; run `node scripts/validate.mjs`)
Codex mock must also emit `cached_input_tokens: 1000` and the agy mock `cache_read_tokens` (pick values); update existing token expectations to include `cached`.
1. Untracked visible: create untracked `n.txt` = `n1\n` in main; `codex --files n.txt` with `MOCK_FILE=n.txt`, `MOCK_ASSERT_FILE=n.txt`, `MOCK_ASSERT_TEXT=n1` -> PASS; main `n.txt` = `n1\nchanged by codex\n`; `git status --porcelain` still shows `?? n.txt`; index unchanged.
2. Chained new file (the real bug): task 1 creates `new.txt` (mock mode that creates `MOCK_FILE` if missing is fine, it already appends); task 2 on `new.txt` -> PASS, content has two `changed by codex` lines.
3. Untracked secret not named: untracked `sub/.npmrc` (not ignored) plus untracked non-secret `vis.txt`; before the run record `sha = git hash-object sub/.npmrc` (no `-w`). Codex on `a.txt` with `MOCK_ASSERT_FILE=vis.txt` -> PASS, `skippedUntracked` contains `sub/.npmrc`, and `git cat-file -e <sha>` fails in main (secret never entered the object DB).
4. Oversize untracked named in `--files` is included (PASS); oversize untracked not named lands in `skippedUntracked`.
4b. Nested repo: untracked `sub2/` created with `git init sub2` -> codex on `a.txt` PASS, `skippedUntracked` contains `sub2/`.
5. Snapshot failure detail: save `.git/index` bytes, write garbage to it -> status FAIL, error starts with `could not snapshot the working tree: ` followed by non-empty text, `calls()` count unchanged (mock not called). Write the saved bytes back in a `finally`.
6. Status totals include `cached` summed over summaries, 0 for old summaries without it.
7. `classifyCodex`/`classifyGemini` unit checks return `cached`.
Each new smoke must fail with its fix reverted (executor checks once, then restores).

## Risks
- Untracked content is written as loose objects into the main repo object DB (like `stash create` already does for tracked changes); secret-named files are excluded for that reason. Size cap limits disk cost.
- Windows MAX_PATH: temp index lives in the run dir, no new deep worktree paths (see learned-verify: worktree path margins are tight).
- `git add` runs clean filters: an untracked file under `filter=lfs` without LFS installed makes the base build fail (status FAIL with the reason, before Codex runs).
- Symlinks on Windows and non-UTF-8 file names are not verified.
- `commit-tree` needs an identity: passed with `-c`, so a repo without user.name/email still works.

## Assumptions
- 5 MiB cap is enough for source files; a named larger file is still included.
- Ignored files are only needed when named in `--files`.
