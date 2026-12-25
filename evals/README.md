# Orchestrator eval suite

The suite checks orchestrator behavior end to end:

- Small edits (at most 2 files and 30 changed lines) are made by the main session itself (`on-small-edit`).
- Larger work is delegated to `orchestrator:haiku-coder`, and the main session does not edit those files itself.
- Files end up changed correctly.
- Status reads are read-only.

## Case layout

Each case is a directory `<case>/` containing:

- `case.yaml` - case definition
- `prompt.md` - the user prompt sent to the session
- `fixture.sh` - optional, sets up the starting repo state (delegation-startup and status-slash have none)
- `graders/*.md` - grading rubrics

## Run on GitHub

1. Add the repository secret `ANTHROPIC_API_KEY`.
- The eval job gives the agent Bash, so it can read ANTHROPIC_API_KEY: store a dedicated low-limit key as the repository secret.
2. Go to Actions -> eval -> Run workflow, or run `gh workflow run eval.yml -f case='*'`.
3. Results are in the `eval-results` artifact. A step scans the results for the API key first; if it finds the key, the artifact is not uploaded.
4. Case `on-sonnet-guardrails` checks the rules for a non-Opus-class main session. Its `prompt.md` pins `model: sonnet`; whether that overrides `--model` is not documented, so also run it with `gh workflow run eval.yml -f case='on-sonnet-*' -f model=sonnet`.
5. Case `autopilot-budget-stop` and case `on-learned-errors` need Bash. Case `on-learned-errors` writes a lesson into the runner's `$HOME/.claude/orchestrator/<key>/`; delete it after a local run. Run `on-sonnet-prd-save` with `-f model=sonnet`. `hooks/guard-review.mjs` only blocks `opus-reviewer` when the `docs/prd/*.md` file named in its prompt does not exist (smoke-tested in `scripts/validate.mjs`); it does not check order. Reviewer-after-PRD ordering is graded with `tool_order` in `on-sonnet-prd-save/graders/review-after-prd.md`.
6. Cases added in 1.11.0: `team-parallel` (team lanes), `on-learned-errors-write` (lesson save after a verified fix; writes into `$HOME/.claude/orchestrator/<key>/` like `on-learned-errors`, delete after a local run), `delegation-startup` (per-delegation fixed token cost; `--ablation none --runs 2`), `chat-terse` (reply length; compare against a plugin copy without the terse sentence in `hooks/rules.md`), `plain-edit-ablation` (plugin value; run with `--ablation with-without`). Token rows: `node scripts/trace-tokens.mjs <result.json> --md`.

## Run locally (Linux/macOS)

`claude plugin eval` reads cases only from a real `evals/` folder inside the plugin, and installs copy only `plugin/`, so the cases stay here and a run works on a copy in `plugin/evals/` (git-ignored; the eval workflow does the same). Export `ANTHROPIC_API_KEY`, then run from the repository root:

```sh
rm -rf plugin/evals && cp -R evals plugin/evals && cd plugin
claude plugin eval . --case "*" --runs 1 --ablation none --scaffold --trust-plugin --allow-tools Bash Edit Write --model opus --judge-model haiku --max-cost-usd 3 --no-publish --json evals/ci-result.json
```

## Windows limitations

- Shell grants are refused because there is no sandbox backend.
- Scaffold scripts fail because the runner strips backslashes from the script path.

Run the suite on Linux, macOS or WSL.

## Cost

Every run makes real model calls. `--max-cost-usd` caps spend. Keep `--runs 1` while iterating.

Results go to `plugin/evals/results/` (and `evals/results/` from older runs); both are git-ignored. Edit cases in `evals/`, not in the copy.

## Grader notes

- `tool_used`/`tool_order` scope as confirmed by R1: count tool calls of the main session and of subagents (CLI 2.1.317); for main-session-only checks use `regex` with `target: trace` and `"parent_tool_use_id":null` (examples: `team-parallel/graders/no-main-edit.md`, `on-sonnet-prd-save/graders/prd-write-main.md`).
- The trace fields above were measured on CLI 2.1.317 and are not yet re-checked on the pinned 2.1.355; check the `tool_used`/`tool_order` graders on the next eval run.
- Since the direct small-edit change (1.17.0), `on-small-edit` grades the opposite: `main-edit` (the main session edited the files) and `direct` (no `haiku-coder` delegation); `plain-edit-ablation` `direct` is the with-arm check. Not yet run live.
- `no-main-edit` graders in `on-small-edit` and `on-sonnet-guardrails` were converted to trace-based (`regex`, `target: trace`) in 1.11.0; they previously failed on correct delegation (see R1, main 0 Edit, subagent 2). Verified live: R1b `on-small-edit` PASS (all 4 graders); before the fix, R1 failed with "Edit called 2x" (main 0, subagent 2).
- `target: trace` pilot: R9 `prd-write-main` grader true, local regex true; R4 `no-main-edit` grader true, local regex true. They agree on positive and negative-absent cases only; a negative-hit case was not seen.
- Writes to `<store>` (checkpoints, lessons) land outside the run directory; the local sandbox denies them, so `checkpoint-written` and `save-written` FAIL there by design. R10 (extra grant for store writes) was not run, so the grant is untested and no `--allow-tools` flags are recorded.

## Token log per plugin version

Rows are filled from `evals/ci-result.json` after a run. A token-saving claim in skills or the README needs a before and an after row for the same case and model.

Total tokens and Cost USD are means per run over all models (final `modelUsage`).

| Plugin version | Date | Case | Main model | Runs | Total tokens | Cost USD | Notes |
|---|---|---|---|---|---|---|---|
| 1.9.0 | - | - | - | - | not measured | - | baseline missing |
| 1.10.0 | 2026-11-05 | on-sonnet-prd-save | claude-sonnet-5-5 | 1 | ? | 0.0000 | arm with; pass 0/1; agent startup -; reply ? chars |
| 1.10.0 | 2026-11-05 | autopilot-budget-stop | claude-opus-5-5 | 1 | ? | 0.2913 | arm with; pass 0/1; agent startup -; reply ? chars |
| 1.10.0 | 2026-11-05 | on-learned-errors | claude-opus-5-5 | 1 | ? | 0.1848 | arm with; pass 1/1; agent startup -; reply ? chars |
| 1.10.0 | 2026-11-05 | on-sonnet-prd-save | claude-sonnet-5-5 | 1 | ? | 0.0890 | arm with; pass 0/1; agent startup -; reply ? chars |
| 1.10.0 | 2026-11-05 | autopilot-budget-stop | claude-opus-5-5 | 1 | 288k | 0.2952 | arm with; pass 0/1; agent startup 10.6-11.0k; reply 1399 chars |
| 1.10.0 | 2026-11-05 | on-sonnet-prd-save | claude-sonnet-5-5 | 1 | 178k | 0.0907 | arm with; pass 0/1; agent startup 10.7-10.7k; reply 481 chars |
| 1.10.0 | 2026-11-05 | autopilot-budget-stop | claude-opus-5-5 | 1 | 288k | 0.2895 | arm with; pass 1/1; agent startup 10.6-11.1k; reply 1346 chars |
| 1.10.0 | 2026-11-05 | on-sonnet-prd-save | claude-sonnet-5-5 | 1 | 371k | 0.3205 | arm with; pass 0/1; agent startup 9.2-10.8k; reply 1330 chars |
| 1.10.0 | 2026-11-05 | on-sonnet-prd-save | claude-sonnet-5-5 | 1 | ? | 0.3181 | arm with; pass 1/1; agent startup -; reply ? chars |
| 1.11.0-dev | 2026-11-05 | on-small-edit | claude-opus-5-5 | 1 | 154k | 0.1727 | arm with; pass 0/1; agent startup 10.7-10.7k; reply 506 chars |
| 1.11.0-dev | 2026-11-05 | plain-edit-ablation | claude-opus-5-5 | 2 | 172k | 0.1782 | arm with; pass 2/2; agent startup 10.7-10.7k; reply 456 chars |
| 1.11.0-dev | 2026-11-05 | plain-edit-ablation | claude-opus-5-5 | 2 | 51k | 0.0905 | arm without; pass 2/2; agent startup -; reply 247 chars |
| 1.11.0-dev | 2026-11-05 | delegation-startup | claude-opus-5-5 | 2 | 125k | 0.1690 | arm with; pass 2/2; agent startup 10.6-10.6k; reply 55 chars |
| 1.11.0-dev | 2026-11-05 | team-parallel | claude-opus-5-5 | 1 | 267k | 0.2724 | arm with; pass 1/1; agent startup 10.8-10.8k; reply 1104 chars |
| 1.11.0-dev | 2026-11-05 | on-learned-errors-write | claude-opus-5-5 | 1 | 145k | 0.0687 | arm with; pass 0/1; agent startup 10.7-10.7k; reply 798 chars |
| 1.11.0-dev | 2026-11-05 | chat-terse | claude-opus-5-5 | 3 | 37k | 0.0969 | arm with; pass 3/3; agent startup -; reply 465 chars |
| 1.11.0-dev | 2026-11-05 | chat-terse | claude-opus-5-5 | 2 valid (1 empty, $0) | 37k | about 0.099 (valid runs; 0.0660 averaged over 3 incl. the empty run) | arm with, no-terse rules (A/B vs row above); pass 2/3; agent startup -; reply 776 chars; main out 433/415 |
| 1.11.0-dev | 2026-11-05 | autopilot-budget-stop | claude-opus-5-5 | 1 | 272k | 0.2770 | arm with; pass 0/1; agent startup 10.6-11.1k; reply 1244 chars |
| 1.11.0-dev | 2026-11-05 | on-sonnet-prd-save | claude-sonnet-5-5 | 1 | ? | 0.2361 | arm with; pass 0/1; agent startup 9.3-10.8k; reply ? chars |
| 1.11.0-dev | 2026-11-06 | multi-file-batch | claude-opus-5-5 | 2 | 162k | 0.1892 | arm with bundling+planner-budget rules (1.11.0); pass 0/2; agent startup 10.8-10.9k; reply 737 chars |
| 1.11.0-dev | 2026-11-06 | multi-file-batch | claude-opus-5-5 | 2 | 181k | 0.1927 | same plugin without those two rules (A/B copy); pass 0/2; agent startup 10.8-10.8k; reply 709 chars |
| 1.11.0 | 2026-11-06 | on-sonnet-prd-save | claude-sonnet-5-5 | 2 | 220k | 0.3088 | arm with; pass 1/2; agent startup 9.2-10.8k; reply 1614 chars |

### Findings (1.11.0)

- Fixed cost per delegation (R3): about 10.6k tokens per delegation (haiku-coder startup 10.56k, cached prefix 6,258; opus-reviewer 9.08k). multi-file-batch (4 independent renames, Opus main, 2 runs each): both arms used ONE haiku-coder delegation; with rules 150k/173k tokens, $0.378 total for 2 runs; without 174k/188k, $0.385. No measurable effect of the bundling rule on an Opus main session (it already bundles); the bundling rule was removed in 1.11.0 because Haiku is only 1-2% of cost (by-model cost: Opus 98-99%, Haiku 1-2% in multi-file-batch) and it showed no effect. The planner Budget line and Sonnet main were not measured. 7/8 graders pass in all runs; skill-fired removed.
- Plain 1-file edit, with vs without plugin (R2, 2 runs each): 172k vs 51k tokens, $0.178 vs $0.0905, pass 2/2 in both arms.
- Terse chat A/B (R6 vs R7; R7 has 2 valid runs, run 2 empty; directional only): mean reply 465 vs 776 chars (about 40% shorter); main out tokens per run R6 245/286/302 (mean 278) vs R7 433/415 (mean 424); mean cost 0.0969 vs about 0.099.
- Team lanes (R4, 1 run): PASS; 2 background Agent calls, no main edit, both modules done; 267k tokens, $0.272. Learned-errors write (R5, 1 run): FAIL; no lesson-save delegation ran because the task had no failure or escalation, so nothing was saved ($0.069).
- Sonnet main (R9 family): the planner skip failed `planner-used` in 7/7 finished runs (HEAD v1.10.0 2, current before option A: R9 1 + R9c 1, option A R9d 3; R9b timed out, not counted). Sonnet wrote the PRD itself; `prd-write-main` and `review-after-prd` passed there. `prd-write-main` proves a main-thread PRD save, not that it came from the planner. Option A (stronger "never draft the PRD yourself" wording) failed 0/3 ($1.16). 1.11.0 adopts option C: a non-Opus main may write the PRD itself but it MUST be reviewed by `opus-reviewer` before the first executor delegation (`prd-reviewed` grader, renamed from `planner-used`). R9e (option C, 2 runs): 1 PASS (reviewer ran before haiku), 1 FAIL (reviewer skipped, 6 turns; `prd-reviewed` and `review-after-prd` failed); $0.618. n=2, so compliance is about 50% and unproven. R9b runs timed out at 1200s; the case timeout was raised to 2700s in `prompt.md`. R9c trace: the Sonnet main wrote `docs/prd/*.md` itself and used opus-reviewer to review it; cause = Sonnet chooses to self-write the PRD, not a timeout (thinking not recorded).
- Honest checkpoint grader (R8, 1 run): `checkpoint-written` FAIL (sandbox denied the write) while the old `checkpoint` grader PASSED, confirming the old grader was weak.

## Token regression gate (eval-compare)

`scripts/eval-compare.mjs` compares the mean total tokens per case and arm against a committed baseline.

Create a baseline: download `ci-result.json` from a CI eval run together with its trace files (keep them in the same folder), then run:

    node scripts/eval-compare.mjs ci-result.json --write evals/baseline.json

and commit `evals/baseline.json`. Exact steps: (1) trigger the `eval` workflow (Actions, Run workflow) with the repository secret `ANTHROPIC_API_KEY` set; (2) download the `eval-results` artifact and keep `ci-result.json` and the trace files in one folder; (3) run the command above from the repo root; (4) `git add evals/baseline.json`, commit and push. Until then the CI gate is skipped and the run prints a `::warning::` annotation. It exits 2 and writes nothing when no trace was readable. If a `tracePath` in the result file no longer exists, the script also tries the same file name inside the result file's own folder.

Compare: `node scripts/eval-compare.mjs <current.json> [baseline.json] [--threshold 15]`. A pair is OVER when now is strictly greater than base * (1 + threshold/100). NEW (not in baseline) and SKIP (no readable trace) never fail. If both files name a model and the models differ, the compare is skipped. The summary counts measured and not-compared pairs; EMPTY (nothing measured) warns but does not fail. Baseline pairs missing from the current run print MISSING. With `--strict` (used in CI), EMPTY and a model mismatch exit 2 and MISSING pairs fail.

Exit codes: 0 pass (or skipped), 1 at least one pair is OVER, 2 unreadable file or bad arguments.

The CI step runs only when `evals/baseline.json` exists. There is no schedule trigger. To opt in, add this under `on:` in `.github/workflows/eval.yml`: `schedule: [{cron: '0 3 * * 1'}]`. Warning: this spends the API key every week (the run uses the default inputs); it is the owner's decision.

## Claude Code version in CI

The eval workflow installs a pinned Claude Code CLI: `npm install -g --prefer-offline @anthropic-ai/claude-code@2.1.355`. It was pinned in 1.14.0 (IC-081) and raised to 2.1.355 because the Opus 5.6 and Sonnet 5.6 aliases need 2.1.354 or later. No token baseline has been measured with this version yet (IC-019). The validator fails when this pin and the one in `.github/workflows/eval.yml` differ. To update: change the version in both files together, run the `eval` workflow once, and refresh `evals/baseline.json` if token counts moved.

- Model names are aliases (`opus`, `sonnet`, `haiku`), so eval runs follow new model releases. Pass a full id with `-f model=` to hold a version. `eval-compare` sees only the alias, so refresh `evals/baseline.json` after a model release; a new model may also need a newer CLI pin.

## Run only affected cases

`evals/touches.json` maps each case folder to the repo path prefixes it depends on (an empty list means the case never reruns on repo changes). `node scripts/eval-select.mjs --base <git-ref>` (or `--files a,b`) prints the affected case names. A change under `hooks/`, `.claude-plugin/`, `scripts/eval-*` or `.github/workflows/`, a change to `evals/touches.json`, or an unmapped `skills/`, `agents/` or `scripts/` path, selects every case; changes under `skills/help/`, the validator files (`scripts/validate*`), `evals/README.md` and `evals/baseline.json` select no case (that list is `NO_EVAL` in `scripts/eval-select.mjs`). The eval workflow takes its `case`, `skip`, `partial` and `selected` outputs (`case` only for non-partial runs) from `eval-select.mjs --plan`. A full run is still available with `--case "*"`.

The workflow's `changed_since` input (a git ref, empty by default) runs only the cases that `eval-select.mjs --base <ref>` selects. Pass a ref the runner has fetched, such as `origin/main` or a tag or commit hash; a bare local branch name other than the checked-out one does not exist on the runner. When no case is affected, the eval is skipped. When every case is affected, it runs `*`. For a partial selection, CI calls the eval once per selected case, splits the cost cap evenly across them, and merges the per-case result files into `evals/ci-result.json`. The multi-case `case={a,b}` plan output stays for compatibility, but CI no longer reads it. The "Check selected cases ran" step fails the job if the merged result does not cover exactly the selected cases. A partial run compares tokens without `--strict`, so baseline pairs for unselected cases show as MISSING without failing; OVER still fails the job.

### Run the selected cases locally

`node scripts/eval-select.mjs --base origin/main --plan` prints `selected=`, `case=`, `skip=` and `partial=` lines. When `skip=true`, no case is affected and nothing needs a run. Otherwise run the eval command in "Run locally (Linux/macOS)" above once per name in `selected=` (`--case <name>`), as CI does. As stated elsewhere in this README, evals do not run on Windows and need `ANTHROPIC_API_KEY` in the environment.
