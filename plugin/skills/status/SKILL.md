---
name: status
description: "Shows the orchestrator state in one short block: mode in this session, plugin version, project lessons, checkpoints, and team/autopilot caps. Read-only. Only runs when the user types /orchestrator:status."
disable-model-invocation: true
---

# Orchestrator status (read-only)

`<store>` is defined in the `learn` skill. Use the session-start `Orchestrator store:`, `Lessons:` and `Checkpoints:` lines when present; run the Store command only if they are missing. This skill writes nothing and delegates nothing: the main session may run the read-only commands below itself. Do not read lesson bodies or checkpoint bodies beyond the lines named.

## Collect
- Mode: `on` unless the latest of `/orchestrator:on` / `/orchestrator:off` in this conversation is off; note whether `team`, `autopilot` or `maestro` is running.
- Plugin version: `version` from `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json`; if that variable is not resolved, read `.claude-plugin/plugin.json` two folders above this skill's folder; if neither works, show `unknown`.
- Guards: `active` when the session-start context has a `Guards: active` line (printed only by the Node hooks); `off` when it has `Guards: off`; also report the read guard as `off` when that line says `read guard off` or `ORCH_READ_GUARD=off`; otherwise `inactive: hooks did not run (Node 18+ not on PATH?)`. The store line does not prove this: the skills can compute the store without Node.
- `<store>`: the path (outside git it uses the project root; say "not a git repo").
- Lessons: ONE row: the `<store>/lessons/*.md` file names, comma-separated, plus whether `learned-map` exists; if missing, suggest `/orchestrator:init`. An empty list shows "none".
- Checkpoints: ONE row: `name (Task)` per `<store>/checkpoints/*.md` (its `Task:` line), comma-separated; legacy `<main>/.claude/orchestrator/checkpoints/*.md` go in the same row marked "(legacy)" (`legacy.md` in the `orchestrator:learn` folder; only if legacy files exist); max 5, then "+N more". An empty list shows "none". If any exist, suggest `/orchestrator:resume <slug>`.
- Legacy: flag if `<main>/.claude/skills/learned-*/SKILL.md` or the legacy checkpoints exist, and suggest per `legacy.md` (`orchestrator:learn` folder; only if legacy files exist).
- Session: delegations so far per agent (haiku-coder, sonnet-dev, opus-planner, opus-reviewer), counted from this conversation; "unknown" after a compaction.
- Main-session tokens: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/budget.mjs" auto --main` (fall back to the plugin root used for the version) and show its MAIN line as one row; sub-agent total: same command without --main.
- Maestro (only when `scripts/maestro-run.mjs` exists): run `node "${CLAUDE_PLUGIN_ROOT}/scripts/maestro-run.mjs" status` and show `Maestro: codex <runs> runs (<input>k in / <output>k out) · gemini ...` from its `totals`; omit the row when both have 0 runs.
- Delegation ledger: run `node "${CLAUDE_PLUGIN_ROOT}/hooks/ledger.mjs" --stats "<store>"` and show its LEDGER line as one row (pass rate per tier over the last 30 days from <store>/delegations.jsonl, written by the SubagentStop hook; findings = a review that found problems; unknown = no STATUS line; api error = STATUS: API ERROR; none of these counts as a pass or a failure).
- Trim savings: run `node "${CLAUDE_PLUGIN_ROOT}/hooks/trim-output.mjs" --stats "<store>" "<session id>"` and show its TRIM line as one row (trims and approximate tokens saved, bytes/4, this session). The session id is the transcript file name without `.jsonl` from the session-start `Digest:` line; if no Digest line was printed, omit the argument and label the row "newest session (may be another session)"; an `unavailable (...)` line means the stats could not be read, not that nothing was trimmed.
- Trim savings, project total: run the same command with `--project` instead of the session id (`... --stats "<store>" --project`) and show its TRIM line as one more row (all sessions of the last 14 days).

## Caps
- Show the defaults and ceilings from `caps.md` in this skill's folder (it mirrors the `## Budget` bullets of `team` and `autopilot`; read those only if `caps.md` is missing); never restate numbers from memory. A cap the user sets (`lanes=N`, `batches=N`) is never raised.

## Report
- One table `Item | Value`, max 16 rows; Lessons and Checkpoints are each one row within the 16 (put the caps in one row if more are needed), then at most 2 suggestion lines (init / resume / legacy).
- No preamble. Reply in the user's language.
