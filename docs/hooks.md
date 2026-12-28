# Hooks

The plugin installs these hooks:

- SessionStart rules (loads the orchestration rules into every session)
- SessionStart session info (store path, lesson index, open checkpoints)
- edit guard (PreToolUse)
- review guard (PreToolUse, Agent/Task)
- read guard (PreToolUse, Read)
- output trim (PostToolUse)
- long-session reminder (UserPromptSubmit)
- delegation ledger (SubagentStop, appends one line per delegation to `delegations.jsonl` in the project store)

Every environment variable, with its default, is in [configuration.md](configuration.md).

## Session info

- SessionStart prints the project store path, a one-line index of saved lessons (at most 10, then a "+N more" count), the 5 newest checkpoints, and a note when legacy files exist, so Claude needs no extra tool calls to find them.
- Needs Node 18+; without Node the skills compute the path themselves.

## Edit guard

- The main session cannot Edit/Write project files (except `docs/prd/`) beyond a small-edit budget of 2 files and 30 changed lines per user request; subagents can.
- `docs/prd/` means the one at the top of the project or of a git repo inside it, so it also works when the session is opened in a parent folder of the repo; a `docs/prd/` elsewhere counts as project files.
- The budget starts again at every user prompt, does not apply in team or autopilot mode, and never covers NotebookEdit.
- Tune it with `ORCH_SMALL_FILES` and `ORCH_SMALL_LINES`; `ORCH_SMALL_EDIT=off` restores the old rule (every main-session edit is denied).
- Turn the whole guard off with `/orchestrator:off` or env `ORCH_GUARD=off`.

## Review guard

- `guard-review`: a PreToolUse hook on Agent/Task that denies `orchestrator:opus-reviewer` when its prompt names a `docs/prd/*.md` file that does not exist.
- It fails open when Node is missing or the check cannot run.
- Turn it off with env `ORCH_GUARD=off`.

## Read guard

- `guard-read`: a PreToolUse hook on Read.
- A main-session Read without `offset`/`limit` of a file over 2000 lines or 100 KB is denied once per file per session, with a hint to use `offset`/`limit`, Grep or the Explore agent; repeating the same Read is allowed.
- Subagents are not affected.
- Fails open.
- Inactive after `/orchestrator:off`.
- Turn it off with env `ORCH_READ_GUARD=off`.

## Output trim

- Bash/PowerShell output is trimmed only when it is over 80 lines AND over 4000 chars.
- It keeps the first 3 lines (10 when any output line looks like an error), up to 10 error/failure lines, and the last 30 lines before the model sees it.
- `git diff/show`, `cat`, `jq`, `Get-Content`, `type`, and JSON output are not line-trimmed (a ~26k-char cap still applies to everything).
- Read, list and search commands at the start of a statement (`ls`, `find`, `git ls-files`, `grep`, `rg`, `head`, `tail`, `sed -n`, `wc`, `Get-ChildItem`, `Select-String`) are line-trimmed only above 300 lines.
- Output of a command that exits non-zero is not trimmed (Claude Code reports it through PostToolUseFailure, which cannot replace output); pipe long test output through `tail`.
- Add `# notrim` to a command, or set env `ORCH_NO_TRIM=1`, for full output; `ORCH_TRIM_TAIL` and `ORCH_TRIM_ERRORS` tune the kept lines ([configuration](configuration.md)).

## Long-session warning

- A long-session warning suggests a checkpoint and a new session when the context grows by 120k tokens (again at +250k and +400k) or after 30 delegations.
- Turn it off with `ORCH_LONG=off`; tune it with `ORCH_LONG_TOKENS`, `ORCH_LONG_REPEAT`, `ORCH_LONG_BYTES` and `ORCH_LONG_DELEGATIONS` ([configuration](configuration.md)).
- `scripts/digest.mjs` gives planners a compact conversation summary.

## Delegation ledger

- SubagentStop hook: appends one line per delegation to `delegations.jsonl` in the project store.
- STATUS is read from the agent's last message; if it has none, from the last `SubagentHandback` report in the agent transcript.
- The status LEDGER row shows the pass rate per tier from that file, counting one result per agent (its last known status).
- `unknown` means no STATUS line was found and `api error` means the agent reported `STATUS: API ERROR`; neither counts as a pass or a failure.

## Guard limits

- The edit guard keeps orchestration discipline; it is not a security boundary.
- It checks only Edit/Write/NotebookEdit (shell writes such as `sed -i` or `>` are not checked), any subagent may edit, and `/orchestrator:off` is user-only (the skill sets `disable-model-invocation: true`).
- Subagents are not guarded at all: executors (haiku-coder, sonnet-dev) can edit and run any shell command by design, and the read-only agents (opus-planner, opus-reviewer) keep Bash for git and test commands, limited only by their instructions.

## Node requirement

- The edit guard, read guard and output trim need Node 18+ on PATH.
- Without Node they do nothing (fail open).
- macOS desktop app: Node from nvm or Homebrew may be missing from the app's PATH; check that `/orchestrator:status` shows `Guards: active` (the session-start `Guards:` line comes only from the hooks), or install Node system-wide.

## Debugging

- Hooks fail open and print nothing on errors.
- Set env `ORCH_DEBUG=1` to write swallowed errors to stderr and to `orchestrator-debug.log` in the hooks' private state dir (`ORCH_STATE_DIR`), because hook stderr on exit 0 is not shown in chat; `ORCH_DEBUG=2` prints full stacks (may include input, do not paste publicly).
- `ORCH_STALE_DAYS` (default 14) sets when lessons and checkpoints are marked stale.
- Hook messages are in English; the model is told to relay them in the user's language.
- Security reports: see [SECURITY.md](../SECURITY.md).
