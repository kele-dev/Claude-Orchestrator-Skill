# PRD: backlog batch 031 (eval.yml CI items)

Branch `improve/p2-batch-031`, cut from `1392979` (P3 batch 030 statuses commit, head of branch improve/p2-batch-030). Only file changed by tasks 1-4: `.github/workflows/eval.yml`. Task 5 edits `docs/improvement/BACKLOG.md`. No push, no PR.

## Goal
Close IC-233, IC-185, IC-216, IC-239 in `.github/workflows/eval.yml` without changing what the workflow evaluates.

## Non-goals
- No change to case selection, eval flags, cost math, baseline compare, or `scripts/*.mjs`.
- No third-party (non `actions/*`) action. No schedule/push trigger.
- No caching of apt packages (see IC-216).

## Tasks (sequential, one commit each, same file)

### 1. IC-233: one source for input defaults
- Delete every `|| '<default>'` fallback on `inputs.*` (lines 41, 42, 43, 45, 72, 116, 117, 118). Keep `inputs.changed_since` as is.
- Defaults stay only in the `on.workflow_dispatch.inputs` definitions (lines 9, 17, 21, 25).
- Add one comment line above the `Validate inputs` step: defaults live only in the input definitions; workflow_dispatch always passes them, and this step rejects an empty value.
- Why safe: workflow_dispatch is the only trigger; an empty runs/max_cost/model/case already fails the existing regex checks at lines 47, 50, 54, 58.
- Accept: `grep -n "|| '" .github/workflows/eval.yml` prints nothing.

### 2. IC-185: shallow checkout, full history only for changed_since
- Line 62: `fetch-depth: 0` -> `fetch-depth: 1`.
- In `Select cases`, after the `if [ -z "$BASE" ]` block and before `eval-select.mjs`, add:
  `git fetch --quiet --no-recurse-submodules --unshallow --tags origin '+refs/heads/*:refs/remotes/origin/*' || { echo "::error::could not fetch the git history that changed_since needs"; exit 1; }`
  This restores what fetch-depth 0 gave (all branches as origin/*, tags, full history) only when changed_since is set.
- Accept: `grep -c 'fetch-depth: 0'` is 0, `grep -c 'fetch-depth: 1'` is 1, and the line number of `grep -n unshallow` is greater than the line of the `exit 0` inside `Select cases`.

### 3. IC-216: cache the npm download of the pinned CLI
- Use split restore/save so nothing the eval agent writes later can enter the cache (the plain `actions/cache` saves at job end, after the agent ran with Bash).
- Directly before `Install Claude Code`: step `Restore npm cache`, `id: npmcache`, `if: steps.select.outputs.skip != 'true'`, `uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0`, `with: path: ~/.npm`, `key: npm-claude-code-${{ runner.os }}-${{ hashFiles('.github/workflows/eval.yml') }}`.
- Directly after `Install Claude Code` (before `Check secret`): step `Save npm cache`, `if: steps.select.outputs.skip != 'true' && steps.npmcache.outputs.cache-hit != 'true'`, `uses: actions/cache/save@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0`, same `path` and `key`.
  The key follows the workflow file, so a pin change gets a fresh cache without repeating the version number.
- Install line becomes `npm install -g --prefer-offline @anthropic-ai/claude-code@2.1.317` (pin text unchanged: `scripts/validate/evals.mjs` checks it against evals/README.md).
- apt stays uncached: bubblewrap and socat are small, apt caching needs root-owned paths, and third-party apt-cache actions are excluded from a workflow that holds an API key. Record that in the backlog row.
- Accept: validate passes (pin check), the cache step uses the SHA above.

### 4. IC-239: scan results for the API key before upload
- Add step `Scan results for API keys`, `id: keyscan`, `if: always()`, `env: ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}`, placed directly before `upload-artifact`.
  `run:` script, exactly (GitHub runs it with `bash -eo pipefail`; grep exit 1 = no match is fine, exit 2 = read error must block; `-R` follows symlinks like upload-artifact does; the key goes in via `-f`, never argv):
  ```bash
  shopt -s nullglob
  t=(evals/ci-result*.json)
  if [ -d evals/results ]; then t+=(evals/results); fi
  [ "${#t[@]}" -gt 0 ] || exit 0
  rc=0; hits=$(grep -RlE -e 'sk-ant-[A-Za-z0-9_-]{20,}' -- "${t[@]}") || rc=$?
  [ "$rc" -le 1 ] || { echo "::error::API key scan failed (grep exit $rc); the artifact is not uploaded"; exit 1; }
  if [ -n "$ANTHROPIC_API_KEY" ]; then
    rc=0; more=$(grep -RlF -f <(printf '%s\n' "$ANTHROPIC_API_KEY") -- "${t[@]}") || rc=$?
    [ "$rc" -le 1 ] || { echo "::error::API key scan failed (grep exit $rc); the artifact is not uploaded"; exit 1; }
    hits=$(printf '%s\n%s\n' "$hits" "$more")
  fi
  hits=$(printf '%s\n' "$hits" | grep -v '^$' | sort -u || true)
  if [ -n "$hits" ]; then
    echo "::error::An API key was found in the eval results; the artifact is not uploaded. Files:"
    printf '%s\n' "$hits"
    exit 1
  fi
  ```
- `upload-artifact` `if:` becomes `always() && steps.keyscan.outcome == 'success'`.
- Update the comment at line 99 to add: results are scanned for the key before upload, and a hit blocks the artifact.
- The agent keeps Bash and the key (the CLI needs both); the dedicated low-limit key advice stays.
- Accept: the local scan test below passes both ways.

### 5. Backlog statuses
`docs/improvement/BACKLOG.md`: in the rows IC-233, IC-185, IC-216, IC-239 change only the Status cell (second-to-last column) from `proposed` to `done`. In the IC-216 row append to the end of the Evidence cell (the 6th column, before ` | S |`): `; cycle 031: npm cache only (restore/save split); apt kept uncached (small packages, root-owned cache, no third-party action in a workflow that holds an API key)`. In the IC-239 row append to the Evidence cell: `; cycle 031: results scanned for the key before upload, a hit or scan error blocks the artifact`. Line 4 becomes `Last updated: <today YYYY-MM-DD> (P2 batch 031)`. Commit `docs(improvement): backlog statuses after P2 batch 031`.

## Verification (every task)
- `node scripts/validate.mjs 2>&1 | tail -n 5` ends `OK: 10 skills, 4 agents, version 1.16.0`.
- YAML parses: `uv run --quiet --with pyyaml python -c "import yaml,sys;yaml.safe_load(open('.github/workflows/eval.yml'))" && echo YAML_OK`.
- Task 4 local scan test: copy the script into a scratch file, run it with `bash -eo pipefail <file>` in a fresh `mktemp -d` dir that has `evals/`. Cases: (a) clean `evals/ci-result.json`, key `sk-ant-test-0123456789abcdefghij` -> exit 0; (b) that key inside `evals/results/x.json` -> exit 1; (c) no result files -> exit 0; (d) key `plainsecret0123` (no sk-ant- form) inside `evals/ci-result.json` -> exit 1 (tests the -F path); (e) symlink `evals/results/link.json` to a file outside evals/ holding the key -> exit 1 (use `MSYS=winsymlinks:nativestrict ln -s`; if Windows refuses, report e as not run); (f) unreadable target (`chmod 000`; if Windows still reads it, report f as not run) -> exit 1. In every case the output must not contain the key text. Report each case's exit code.

## Risks
- `claude plugin eval` might read git history; with depth 1 and no changed_since it would see one commit. Assumption: it does not (it works on the checkout tree). Revert task 2 if a CI run shows otherwise.
- CI cannot run locally (no sandbox backend on Windows); the first real run is on dispatch.
- The regex scan can block an artifact on a false positive; that fails safe.

## Commit form
Path-limited, one per task: `git commit -m "<subject>" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- <paths>`, subject `improve(<dimension>): <title> (IC-nnn)`; dimensions: IC-233 and IC-185 and IC-216 `dx`, IC-239 `security`.
