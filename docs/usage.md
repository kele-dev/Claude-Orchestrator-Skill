# Usage

Orchestration mode is active automatically in every session. Manual commands are listed below. See also [hooks](hooks.md) and [configuration](configuration.md).

## Commands

### `/orchestrator:on`

- Turn on (or `/orchestrator:on <task>` to give a task directly).
- Optional `budget=<N>k` (e.g. `/orchestrator:on budget=50k <task>`) stops before the next group once the budget script reports OVER, with status BUDGET and a checkpoint.
- See the legend under [Token-saving defaults](#token-saving-defaults) for `?` and `UNKNOWN`.

### `/orchestrator:off`

- Turn off for the rest of this session (Claude works directly as usual)

### `/orchestrator:team <task>`

- Parallel mode: the main session splits the work into lanes that own separate files, Haiku lanes run at the same time, only failed lanes are retried.
- Caps: 3 lanes (4 only at plan time, when the work has 4 or more independent, file-disjoint parts), 2 fix rounds per lane, raised automatically up to 4 rounds only while fixes make progress (a cap you set, e.g. `lanes=N`, is never raised; optional `budget=<N>k` stops with status BUDGET and a checkpoint once the agents' total tokens reach it).
- Lanes that need each other's files cooperate through the main session.
- Add `--dry-run` to see the lane plan first.
- When the PRD has a task table, the lane plan comes from `scripts/plan-dag.mjs`.
- `isolate=worktree` (opt-in) runs each lane in its own git worktree; needs `worktree.baseRef` set to `"head"` in settings, no uncommitted tracked changes outside `docs/prd/`, and `commit=batch` on, otherwise it warns and uses the shared tree; passed lanes are copied back into the main tree.

### `/orchestrator:autopilot <task>`

- Autonomous mode: one short clarification round, a PRD, then batch after batch without asking in between, until done or a cap is hit.
- Caps: 5 batches, 2 fix rounds per batch, raised automatically up to 8 batches / 4 rounds only while work keeps passing (a cap you set, e.g. `batches=N`, is never raised; optional `budget=<N>k` stops with status BUDGET and a checkpoint once the agents' total tokens reach it).
- Add `--dry-run` to see the plan first.

### Mode suggestions

- Claude suggests `team` or `autopilot` when a task fits, but always starts in `on` mode; you decide whether to switch.

### `/orchestrator:maestro <task>`

- Opt-in mode: Codex writes, Gemini (Antigravity CLI) reviews with every tool denied, Claude plans and verifies; run `setup` first, then `on` per project.
- See the [Maestro section](#maestro) below.

### `/orchestrator:learn [list | add <lesson> | remove <lesson> | prune]`

- Project lessons: at the end of a task Claude decides by itself whether to save up to 3 verified lessons (working test commands, root causes, pitfalls) and fixes or removes outdated ones, as local files in the project store (see [Data location](#data-location) below), so every later session in that project can read them, also from a git worktree.
- Nothing is written into the repo.
- Old `.claude/skills/learned-*` lessons are still read and copied into the store on the next save.

### `/orchestrator:init [--refresh]`

- Maps a new project in one cheap Haiku pass: stack, key folders, and verified test/build/lint commands, saved as the `learned-map` lesson.
- It also writes `verify.sh` in the project store (or `verify.ps1` with PowerShell when Git Bash is missing), one command that runs the verified checks and prints `VERIFY: PASS|FAIL`.

### `/orchestrator:resume [<slug>]`

- Continues long work from a checkpoint after a context limit, rate limit, `/compact`, or crash. team/autopilot write checkpoints automatically at stops and between waves/batches.
- Checkpoints are kept in the project store.

### `/orchestrator:status`

- Read-only summary: mode in this session, plugin version, project lessons, checkpoints, and team/autopilot caps.

### `/orchestrator:help`

- Short list of commands, kill switches and where the docs live (release notes: [CHANGELOG.md](../CHANGELOG.md))

### `commit=batch`

- team/autopilot: one local commit per passed wave or batch, with a conventional message; never pushed.

## Data location

- Lessons, checkpoints, and `verify.sh` are stored per project in `~/.claude/orchestrator/<project-key>/` (`lessons/`, `checkpoints/`, `verify.sh`).
- This store is shared by the main checkout and all git worktrees, is never committed, and needs no git ignore entries.
- The `<project-key>` comes from the git remote origin URL (credentials stripped), so separate clones of one repo share a store; without a remote it comes from the folder path, and an existing path-based folder keeps being used even if a remote-based folder also exists.
- Older lessons in the project's `.claude/` folders are still read and copied into the store on the next lesson save (per topic missing from the store).
- Older checkpoints are not migrated: `resume` and `status` still read them and mark them as legacy; delete them yourself once that work is finished.

## Token-saving defaults

- Concise answers: no preamble, no restated plan, tables or bullets; detail only when you ask.
- Test/build output is trimmed before it reaches the main session; large suites are run by Haiku, which reports only PASS/FAIL and the first error.
- Small edits are made by the main session itself, with no subagent startup, brief or report: at most 2 files and 30 changed lines per request, outside team and autopilot mode. Larger work is delegated as before. For a 2-file rename (`plain-edit-ablation`, plugin 1.11.0-dev) the delegated run used 172k tokens and the run without the plugin 51k; the direct-edit run is not measured yet.
- The main session dictates exact text only for small edits it delegates; for long content it writes a spec and the executor writes the file.
- One self-review pass before reporting on full-path or multi-file doc/config work, so you need fewer review rounds.
- A `learned-map` lesson (max 20 lines) remembers the project layout and commands, so new sessions skip re-exploring.
- Claude suggests a new session or `/compact` when you switch to an unrelated task.
- Every report ends with one token line per agent, e.g. `Tokens: audit Explore 96k · batch1 haiku-coder 12k · 3 delegations, total ≈125k`.
- Code questions and test-failure triage go to Haiku; the main session reads only a short answer with file:line references.
- Briefs start with a type (`TYPE: EDIT | CREATE | RUN | TRIAGE | SCAN | COMMIT | APPLY`) that Haiku already knows, so briefs stay short.
- Before verifying a larger change, Haiku scans the diff for mechanical mistakes; the main session reads only the flagged hunks and the main logic.
- In a long conversation Claude writes a checkpoint and suggests continuing in a new session.
- Always-loaded rules are smaller: `hooks/rules.md` is shortened, and `orchestrator:on` is split into a core plus an on-demand `reference.md`.
- A long-session warning suggests a checkpoint and a new session when the context grows by 120k tokens (again at +250k and +400k) or after 30 delegations. Turn it off with `ORCH_LONG=off`; tune it with `ORCH_LONG_TOKENS`, `ORCH_LONG_REPEAT`, `ORCH_LONG_BYTES` and `ORCH_LONG_DELEGATIONS` ([configuration](configuration.md)). `scripts/digest.mjs` gives planners a compact conversation summary.
- `node plugin/scripts/otel-export.mjs <transcript.jsonl> [--out <file>]` exports a session as OTLP/JSON spans (OpenTelemetry GenAI conventions: agent calls, tool calls, token usage; no prompts, message text or tool output) for Jaeger, Langfuse or Grafana.

Legend:

- `?` means that agent's completion notice had no usage data.
- `UNKNOWN` (budget) means the total could not be counted because some agents lack usage or the transcript was unreadable.

## Maestro

- Opt-in mode for one task at a time: Codex CLI writes the code in a temporary git worktree, Gemini (Antigravity CLI) reviews with every tool denied, and Claude plans and verifies.
- The patch reaches your tree only after path, snapshot and conflict checks; any status other than PASS falls back to the normal Claude ladder.

### Setup and requirements

- Requirements: Codex CLI logged in with your ChatGPT account, Antigravity CLI logged in with your Google AI Pro account, Node 18+, and Git.
- Run `/orchestrator:maestro setup` first to check both CLIs, then `/orchestrator:maestro on` in each project where you want it.
- Turn it off with `/orchestrator:maestro off`.

### Privacy

- Code is sent to OpenAI (Codex) and Google (Gemini through Antigravity CLI).
- Tracked files with secret-style names are removed from Codex's working copy unless named in `--files`; this only prevents accidental reading and is not a boundary: the files stay in git history (`git show <commit>:.env` works in the worktree) and the main checkout is readable on disk, so keep real secrets out of git.
- Gemini skips secret paths in its prompt.
- Both CLIs use your own subscription login; no API keys.

## Plugin contents

Skills and agents (hooks are described in [hooks.md](hooks.md)):

- Skills `on` and `off`: the PRD -> delegate -> escalate -> review flow, and the switch to turn it off.
- Skills `team` and `autopilot` (user-invoked only): parallel and autonomous modes on top of `on`, with hard caps to keep token cost bounded.
- Skill `learn`: project lessons saved and maintained automatically as local files in the project store; one report line tells you what changed, and the manual commands are optional.
- Skills `init`, `resume`, and `status`: one-pass project map, checkpoints to continue in a new session, and a read-only state summary.
- Agents `haiku-coder` (executor), `sonnet-dev` (escalation), `opus-reviewer` (review, read-only; now runs on Opus), `opus-planner` (hard-design PRD and diagnosis when the main session is not Opus-class, read-only).

## Permission prompts

- The plugin cannot change permissions.
- To keep subagents from waiting for approval so often, pick the **Accept edits** mode when opening a session, or add this to `~/.claude/settings.json`:

```json
{ "permissions": { "defaultMode": "acceptEdits", "allow": ["Bash(npm test *)", "Bash(git diff *)", "Bash(git status *)"] } }
```

- `/orchestrator:team` runs its lanes as background subagents, which cannot show you permission prompts.
- Use it with **Accept edits** (or auto) mode, or a lane may fail when an edit or command needs approval.
