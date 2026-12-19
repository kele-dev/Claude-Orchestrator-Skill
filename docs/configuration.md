# Configuration (environment variables)

All settings are optional environment variables read by the hooks. Set them in your shell or in the `env` block of Claude Code `settings.json`. An invalid value falls back to the default.

## Kill switches

| Variable | Effect |
|---|---|
| `ORCH_GUARD=off` | Turns off the edit guard and the review guard. |
| `ORCH_SMALL_EDIT=off` | Keeps the edit guard on but stops direct small edits: every main-session edit is denied. |
| `ORCH_READ_GUARD=off` | Turns off the large-read guard. |
| `ORCH_NO_TRIM=1` | Turns off output trimming (or add `# notrim` to one command). |
| `ORCH_LONG=off` | Turns off the long-session warning. |

## Direct small edits

The edit guard lets the main session Edit/Write project files itself for small changes, counted per user request (the budget starts again at every prompt). Lines that stay the same at the start and end of an edit are not counted; `replace_all` counts every occurrence. Not used in team or autopilot mode, and never for NotebookEdit.

| Variable | Default | Effect |
|---|---|---|
| `ORCH_SMALL_EDIT` | on | `off` denies every main-session edit again (everything is delegated, the behaviour before this setting). |
| `ORCH_SMALL_FILES` | 2 | Files the main session may edit directly per request. |
| `ORCH_SMALL_LINES` | 30 | Changed lines the main session may edit directly per request, over all files. |

## Output trim

| Variable | Default | Effect |
|---|---|---|
| `ORCH_TRIM_TAIL` | 30 | How many last lines a trimmed output keeps. |
| `ORCH_TRIM_ERRORS` | 10 | Maximum number of error or failure lines kept from the middle. |

Output is trimmed only when it is over 80 lines and over 4000 characters. The first 3 lines (10 when an error line is found) are always kept.

## Long-session warning

| Variable | Default | Effect |
|---|---|---|
| `ORCH_LONG_TOKENS` | 120000 | Context growth in tokens before the first warning. |
| `ORCH_LONG_REPEAT` | `250000,400000` | Later warnings: a comma list of positive integers above the first threshold, or `off`. Entries that are not positive integers or not above the first threshold are ignored; if none remain, no repeat warnings are shown. |
| `ORCH_LONG_BYTES` | 2 MB | Transcript size used instead of tokens when message usage is missing. |
| `ORCH_LONG_DELEGATIONS` | 30 | Delegations before the warning. |

## State and debugging

| Variable | Default | Effect |
|---|---|---|
| `ORCH_STATE_DIR` | `<tmpdir>/orchestrator-<uid>/` (private, 0700, owner-checked) | Where the hooks keep marker and state files and the debug log. |
| `ORCH_STALE_DAYS` | 14 | Days before a lesson or checkpoint is marked stale at session start; `off` disables stale marks. |
| `ORCH_DEBUG` | unset | `1` writes swallowed hook errors (shortened, quoted input masked) to stderr and to `orchestrator-debug.log` in the state dir; at 256 KB it moves to `orchestrator-debug.log.1`. `2` prints full stacks, which may include input: do not paste them publicly. |

## Maintainers

| Variable | Effect |
|---|---|
| `ORCH_VALIDATE_SERIAL=1` | Runs the `scripts/validate.mjs` sections one after another in one process instead of in parallel. |
