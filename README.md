# Claude Orchestrator Skill

Bahasa Indonesia: plugin ini membalas dalam bahasa pengguna. Lihat [ringkasan](#ringkasan-bahasa-indonesia).

Claude Code plugin for token-saving orchestration: the main session (any model; Opus-class recommended) thinks and writes the PRD, `haiku-coder` executes, and `sonnet-dev` handles escalation. The main session makes only small edits itself (at most 2 files and 30 changed lines per request) and delegates everything else.
Runs on Windows, macOS, and Linux.

## Installation

### Prerequisites

- Claude Code.
- Node 18+ on PATH (hooks: guards, trim, session info; without it they do nothing).
- git 2.31+ (project store key).
- bash for `verify.sh` (Git Bash on Windows), or `verify.ps1` with PowerShell when Git Bash is missing.

**Terminal (Windows, macOS, Linux)** - one command:

```bash
claude plugin install orchestrator --marketplace kele-dev/Claude-Orchestrator-Skill
```

If your version of Claude Code does not support the command above, use these two commands:

```bash
claude plugin marketplace add kele-dev/Claude-Orchestrator-Skill
claude plugin install orchestrator@kele-dev
```

Inside a `claude` session you can also run: `/plugin marketplace add kele-dev/Claude-Orchestrator-Skill`, then `/plugin install orchestrator@kele-dev`.

**Claude Desktop (Code tab)** - click `+` next to the prompt box, select **Add plugins**, add the marketplace `kele-dev/Claude-Orchestrator-Skill`, then install `orchestrator` with **User** scope.

After installing, start a new session (Opus recommended as the main model). User scope means it applies to all projects.

Update: `claude plugin update orchestrator@kele-dev`. Start a new session after updating.

Uninstall: `claude plugin uninstall orchestrator@kele-dev`. The per-project store in `~/.claude/orchestrator/` (lessons, checkpoints) is kept; delete it by hand if you no longer need it.

## Usage

Orchestration mode is active automatically in every session. Manual commands:

- `/orchestrator:on` - turn on (or `/orchestrator:on <task>` to give a task directly); optional `budget=<N>k` (e.g. `/orchestrator:on budget=50k <task>`) stops before the next group once the budget script reports OVER, with status BUDGET and a checkpoint. See the legend under the token example (Token-saving defaults) for `?` and `UNKNOWN`.
- `/orchestrator:off` - turn off for the rest of this session (Claude works directly as usual)
- `/orchestrator:team <task>` - parallel mode: the main session splits the work into lanes that own separate files, Haiku lanes run at the same time, only failed lanes are retried. Caps: 3 lanes (4 only at plan time, when the work has 4 or more independent, file-disjoint parts), 2 fix rounds per lane, raised automatically up to 4 rounds only while fixes make progress (a cap you set, e.g. `lanes=N`, is never raised; optional `budget=<N>k` stops with status BUDGET and a checkpoint once the agents' total tokens reach it). Lanes that need each other's files cooperate through the main session. Add `--dry-run` to see the lane plan first. When the PRD has a task table, the lane plan comes from `scripts/plan-dag.mjs`. `isolate=worktree` (opt-in) runs each lane in its own git worktree; needs `worktree.baseRef` set to `"head"` in settings, no uncommitted tracked changes outside `docs/prd/`, and `commit=batch` on, otherwise it warns and uses the shared tree; passed lanes are copied back into the main tree.
- `/orchestrator:autopilot <task>` - autonomous mode: one short clarification round, a PRD, then batch after batch without asking in between, until done or a cap is hit. Caps: 5 batches, 2 fix rounds per batch, raised automatically up to 8 batches / 4 rounds only while work keeps passing (a cap you set, e.g. `batches=N`, is never raised; optional `budget=<N>k` stops with status BUDGET and a checkpoint once the agents' total tokens reach it). Add `--dry-run` to see the plan first.
- Claude suggests `team` or `autopilot` when a task fits, but always starts in `on` mode; you decide whether to switch.
- `/orchestrator:maestro <task>` - opt-in mode: Codex writes, Gemini (Antigravity CLI) reviews with every tool denied, Claude plans and verifies; run `setup` first, then `on` per project. See the Maestro section below.
- `/orchestrator:learn [list | add <lesson> | remove <lesson> | prune]` - project lessons: at the end of a task Claude decides by itself whether to save up to 3 verified lessons (working test commands, root causes, pitfalls) and fixes or removes outdated ones, as local files in the project store (see Data location below), so every later session in that project can read them, also from a git worktree. Nothing is written into the repo. Old `.claude/skills/learned-*` lessons are still read and copied into the store on the next save.
- `/orchestrator:init [--refresh]` - maps a new project in one cheap Haiku pass: stack, key folders, and verified test/build/lint commands, saved as the `learned-map` lesson. It also writes `verify.sh` in the project store (or `verify.ps1` with PowerShell when Git Bash is missing), one command that runs the verified checks and prints `VERIFY: PASS|FAIL`.
- `/orchestrator:resume [<slug>]` - continues long work from a checkpoint after a context limit, rate limit, `/compact`, or crash. team/autopilot write checkpoints automatically at stops and between waves/batches. Checkpoints are kept in the project store.
- `/orchestrator:status` - read-only summary: mode in this session, plugin version, project lessons, checkpoints, and team/autopilot caps.
- `/orchestrator:help` - short list of commands, kill switches and where the docs live (release notes: [CHANGELOG.md](CHANGELOG.md))
- `commit=batch` (team/autopilot) - one local commit per passed wave or batch, with a conventional message; never pushed.

**Data location:** lessons, checkpoints, and `verify.sh` are stored per project in `~/.claude/orchestrator/<project-key>/` (`lessons/`, `checkpoints/`, `verify.sh`). This store is shared by the main checkout and all git worktrees, is never committed, and needs no git ignore entries. The `<project-key>` comes from the git remote origin URL (credentials stripped), so separate clones of one repo share a store; without a remote it comes from the folder path, and an existing path-based folder keeps being used even if a remote-based folder also exists. Older lessons in the project's `.claude/` folders are still read and copied into the store on the next lesson save (per topic missing from the store). Older checkpoints are not migrated: `resume` and `status` still read them and mark them as legacy; delete them yourself once that work is finished.

### Token-saving defaults
- Concise answers: no preamble, no restated plan, tables or bullets; detail only when you ask.
- Test/build output is trimmed before it reaches the main session; large suites are run by Haiku, which reports only PASS/FAIL and the first error.
- Small edits are made by the main session itself, with no subagent startup, brief or report: at most 2 files and 30 changed lines per request, outside team and autopilot mode. Larger work is delegated as before. For a 2-file rename (`plain-edit-ablation`, plugin 1.11.0-dev) the delegated run used 172k tokens and the run without the plugin 51k; the direct-edit run is not measured yet.
- The main session dictates exact text only for small edits it delegates; for long content it writes a spec and the executor writes the file.
- One self-review pass before reporting on full-path or multi-file doc/config work, so you need fewer review rounds.
- A `learned-map` lesson (max 20 lines) remembers the project layout and commands, so new sessions skip re-exploring.
- Claude suggests a new session or `/compact` when you switch to an unrelated task.
- Every report ends with one token line per agent, e.g. `Tokens: audit Explore 96k · batch1 haiku-coder 12k · 3 delegations, total ≈125k`.

`?` means that agent's completion notice had no usage data; `UNKNOWN` (budget) means the total could not be counted because some agents lack usage or the transcript was unreadable.

- Code questions and test-failure triage go to Haiku; the main session reads only a short answer with file:line references.
- Briefs start with a type (`TYPE: EDIT | CREATE | RUN | TRIAGE | SCAN | COMMIT | APPLY`) that Haiku already knows, so briefs stay short.
- Before verifying a larger change, Haiku scans the diff for mechanical mistakes; the main session reads only the flagged hunks and the main logic.
- In a long conversation Claude writes a checkpoint and suggests continuing in a new session.
- Always-loaded rules are smaller: `hooks/rules.md` is shortened, and `orchestrator:on` is split into a core plus an on-demand `reference.md`.
- A long-session warning suggests a checkpoint and a new session when the context grows by 120k tokens (again at +250k and +400k) or after 30 delegations. Turn it off with `ORCH_LONG=off`; tune it with `ORCH_LONG_TOKENS`, `ORCH_LONG_REPEAT`, `ORCH_LONG_BYTES` and `ORCH_LONG_DELEGATIONS` ([configuration](docs/configuration.md)). `scripts/digest.mjs` gives planners a compact conversation summary.
- `node plugin/scripts/otel-export.mjs <transcript.jsonl> [--out <file>]` exports a session as OTLP/JSON spans (OpenTelemetry GenAI conventions: agent calls, tool calls, token usage; no prompts, message text or tool output) for Jaeger, Langfuse or Grafana.

### Hooks

- Session info: SessionStart prints the project store path, a one-line index of saved lessons (at most 10, then a "+N more" count), the 5 newest checkpoints, and a note when legacy files exist, so Claude needs no extra tool calls to find them. Needs Node 18+; without Node the skills compute the path themselves.
- Output trim: Bash/PowerShell output is trimmed only when it is over 80 lines AND over 4000 chars. It keeps the first 3 lines (10 when any output line looks like an error), up to 10 error/failure lines, and the last 30 lines before the model sees it. `git diff/show`, `cat`, `jq`, `Get-Content`, `type`, and JSON output are not line-trimmed (a ~26k-char cap still applies to everything). Read, list and search commands at the start of a statement (`ls`, `find`, `git ls-files`, `grep`, `rg`, `head`, `tail`, `sed -n`, `wc`, `Get-ChildItem`, `Select-String`) are line-trimmed only above 300 lines. Output of a command that exits non-zero is not trimmed (Claude Code reports it through PostToolUseFailure, which cannot replace output); pipe long test output through `tail`. Add `# notrim` to a command, or set env `ORCH_NO_TRIM=1`, for full output; `ORCH_TRIM_TAIL` and `ORCH_TRIM_ERRORS` tune the kept lines ([configuration](docs/configuration.md)).
- Edit guard: the main session cannot Edit/Write project files (except `docs/prd/`) beyond a small-edit budget of 2 files and 30 changed lines per user request; subagents can. The budget starts again at every user prompt, does not apply in team or autopilot mode, and never covers NotebookEdit. Tune it with `ORCH_SMALL_FILES` and `ORCH_SMALL_LINES`; `ORCH_SMALL_EDIT=off` restores the old rule (every main-session edit is denied). Turn the whole guard off with `/orchestrator:off` or env `ORCH_GUARD=off`.
- Guard limits: the edit guard keeps orchestration discipline; it is not a security boundary. It checks only Edit/Write/NotebookEdit (shell writes such as `sed -i` or `>` are not checked), any subagent may edit, and `/orchestrator:off` is user-only (the skill sets `disable-model-invocation: true`). Subagents are not guarded at all: executors (haiku-coder, sonnet-dev) can edit and run any shell command by design, and the read-only agents (opus-planner, opus-reviewer) keep Bash for git and test commands, limited only by their instructions.
- Security reports: see [SECURITY.md](SECURITY.md).
- Debugging: hooks fail open and print nothing on errors. Set env `ORCH_DEBUG=1` to write swallowed errors to stderr and to `orchestrator-debug.log` in the hooks' private state dir (`ORCH_STATE_DIR`), because hook stderr on exit 0 is not shown in chat; `ORCH_DEBUG=2` prints full stacks (may include input, do not paste publicly). `ORCH_STALE_DAYS` (default 14) sets when lessons and checkpoints are marked stale.
- Configuration: every environment variable, with its default, is in [docs/configuration.md](docs/configuration.md).
- The edit guard, read guard and output trim need Node 18+ on PATH. Without Node they do nothing (fail open). macOS desktop app: Node from nvm or Homebrew may be missing from the app's PATH; check that `/orchestrator:status` shows `Guards: active` (the session-start `Guards:` line comes only from the hooks), or install Node system-wide.
- Hook messages are in English; the model is told to relay them in the user's language.
- Review guard (`guard-review`): a PreToolUse hook on Agent/Task that denies `orchestrator:opus-reviewer` when its prompt names a `docs/prd/*.md` file that does not exist. It fails open when Node is missing or the check cannot run. Turn it off with env `ORCH_GUARD=off`.
- Read guard (`guard-read`): a PreToolUse hook on Read. A main-session Read without `offset`/`limit` of a file over 2000 lines or 100 KB is denied once per file per session, with a hint to use `offset`/`limit`, Grep or the Explore agent; repeating the same Read is allowed. Subagents are not affected. Fails open. Inactive after `/orchestrator:off`. Turn it off with env `ORCH_READ_GUARD=off`.

## Maestro (`/orchestrator:maestro`)

Opt-in mode for one task at a time: Codex CLI writes the code in a temporary git worktree, Gemini (Antigravity CLI) reviews with every tool denied, and Claude plans and verifies. The patch reaches your tree only after path, snapshot and conflict checks; any status other than PASS falls back to the normal Claude ladder.

- Requirements: Codex CLI logged in with your ChatGPT account, Antigravity CLI logged in with your Google AI Pro account, Node 18+, and Git.
- Run `/orchestrator:maestro setup` first to check both CLIs, then `/orchestrator:maestro on` in each project where you want it.
- Privacy: Code is sent to OpenAI (Codex) and Google (Gemini through Antigravity CLI). Tracked files with secret-style names are removed from Codex's working copy unless named in `--files`; this only prevents accidental reading and is not a boundary: the files stay in git history (`git show <commit>:.env` works in the worktree) and the main checkout is readable on disk, so keep real secrets out of git. Gemini skips secret paths in its prompt. Both CLIs use your own subscription login; no API keys.
- Turn it off with `/orchestrator:maestro off`.

## Plugin contents

- Skills `on` and `off`: the PRD -> delegate -> escalate -> review flow, and the switch to turn it off.
- Skills `team` and `autopilot` (user-invoked only): parallel and autonomous modes on top of `on`, with hard caps to keep token cost bounded.
- Skill `learn`: project lessons saved and maintained automatically as local files in the project store; one report line tells you what changed, and the manual commands are optional.
- Skills `init`, `resume`, and `status`: one-pass project map, checkpoints to continue in a new session, and a read-only state summary.
- Agents `haiku-coder` (executor), `sonnet-dev` (escalation), `opus-reviewer` (review, read-only; now runs on Opus), `opus-planner` (hard-design PRD and diagnosis when the main session is not Opus-class, read-only).
- Hooks: SessionStart rules (loads the orchestration rules into every session), SessionStart session info (store path, lesson index, open checkpoints), edit guard (PreToolUse), review guard (PreToolUse, Agent/Task), read guard (PreToolUse, Read), output trim (PostToolUse), long-session reminder (UserPromptSubmit), delegation ledger (SubagentStop, appends one line per delegation to `delegations.jsonl` in the project store). The status LEDGER row shows the pass rate per tier from that file; `unknown` means no STATUS line was found and `api error` means the agent reported `STATUS: API ERROR`; neither counts as a pass or a failure.

## Optional: reduce permission prompts

The plugin cannot change permissions. To keep subagents from waiting for approval so often, pick the **Accept edits** mode when opening a session, or add this to `~/.claude/settings.json`:

```json
{ "permissions": { "defaultMode": "acceptEdits", "allow": ["Bash(npm test *)", "Bash(git diff *)", "Bash(git status *)"] } }
```

`/orchestrator:team` runs its lanes as background subagents, which cannot show you permission prompts. Use it with **Accept edits** (or auto) mode, or a lane may fail when an edit or command needs approval.

## Moving from the old installer version

If you previously installed via `install.ps1`, delete `haiku-coder.md`, `sonnet-dev.md`, and `opus-reviewer.md` from `~/.claude/agents/`, the folder `~/.claude/skills/orkestrator/`, and the `BEGIN/END:orkestrasi` block in `~/.claude/CLAUDE.md`.

## Ringkasan (Bahasa Indonesia)

- Pasang: `claude plugin install orchestrator --marketplace kele-dev/Claude-Orchestrator-Skill`
- Prasyarat: Node 18+ di PATH, git 2.31+, bash (Git Bash di Windows); setelah update buka sesi baru; uninstall tidak menghapus ~/.claude/orchestrator/.
- Aktifkan: `/orchestrator:on`
- Matikan untuk sesi ini: `/orchestrator:off`
- Mode paralel: `/orchestrator:team <tugas>` (beberapa lane Haiku jalan bersamaan, maks 3 lane, 2 putaran fix per lane)
- Mode otomatis: `/orchestrator:autopilot <tugas>` (batch demi batch tanpa bertanya, maks 5 batch, 2 putaran fix per batch)
- Tambahkan `--dry-run` untuk melihat rencananya dulu.
- `/orchestrator:init` - memetakan proyek sekali dan menulis learned-map
- `/orchestrator:resume <slug>` - melanjutkan dari checkpoint di sesi baru
- `/orchestrator:status` - ringkasan read-only: mode, versi, guard, store, lessons, checkpoint
- `/orchestrator:help` - daftar singkat perintah, kill switch, dan lokasi dokumen
- `budget=<N>k` - batas token untuk semua delegasi
- Edit guard: sesi utama hanya boleh Edit/Write langsung untuk edit kecil, maks 2 file dan 30 baris berubah per permintaan (bukan di mode team/autopilot, tidak untuk NotebookEdit); selebihnya ditolak kecuali `docs/prd/`; subagent boleh; batas diatur dengan `ORCH_SMALL_FILES` dan `ORCH_SMALL_LINES`; `ORCH_SMALL_EDIT=off` membuat edit kecil juga didelegasikan; matikan seluruh guard dengan `/orchestrator:off` atau env `ORCH_GUARD=off`.
- Batas guard: guard menjaga disiplin orkestrasi, bukan batas keamanan; hanya Edit/Write/NotebookEdit yang dicek, penulisan lewat shell tidak dicek.
- `commit=batch` (team/autopilot): satu commit lokal per wave/batch yang lulus, tidak pernah di-push.
- Lokasi data: lessons, checkpoint dan `verify.sh` disimpan per project di `~/.claude/orchestrator/<project-key>/`, dipakai bersama semua worktree, tidak pernah di-commit.
- cek `Guards: active` di `/orchestrator:status` (tanpa Node guard mati diam-diam)
- `/orchestrator:maestro setup`, lalu `/orchestrator:maestro on` - mode opsional: Codex menulis kode, Gemini mereview, Claude merencanakan dan memverifikasi; matikan dengan `/orchestrator:maestro off`
- `ORCH_DEBUG=1` menulis error hook ke stderr dan ke `orchestrator-debug.log` di state dir pribadi hook (`ORCH_STATE_DIR`), karena stderr hook pada exit 0 tidak tampil di chat
- Semua env var beserta default-nya ada di [docs/configuration.md](docs/configuration.md).
- `node plugin/scripts/otel-export.mjs <transcript.jsonl> [--out <file>]` mengekspor sesi sebagai span OTLP/JSON (konvensi GenAI OpenTelemetry: panggilan agent, tool, pemakaian token; tanpa isi prompt, pesan atau output tool) untuk Jaeger, Langfuse atau Grafana.
- Read guard (`guard-read`): Read sesi utama tanpa `offset`/`limit` untuk file di atas 2000 baris atau 100 KB ditolak sekali per file per sesi (gunakan `offset`/`limit`, Grep, atau agent Explore); Read yang sama diulang diizinkan; subagent tidak terpengaruh; matikan dengan `ORCH_READ_GUARD=off`
- Claude akan menyarankan team/autopilot kalau tugasnya cocok, tapi default tetap `on`. Batas iterasi naik otomatis (maks 4 putaran fix) hanya selama perbaikannya ada kemajuan.
- Belajar: di akhir tugas Claude sendiri yang memutuskan pelajaran mana yang disimpan (maks 3, hanya yang sudah terbukti), serta memperbaiki atau menghapus yang usang, sebagai file lokal di store project (`~/.claude/orchestrator/<project-key>/lessons/`). Satu baris di laporan memberi tahu apa yang berubah. `/orchestrator:learn list` untuk melihat, `prune` untuk merapikan.
- Hemat token: edit kecil dikerjakan langsung tanpa delegasi, jawaban ringkas, output test dipotong, Opus tidak mendikte file panjang, self-review sebelum lapor, `learned-map` untuk peta project, saran sesi baru saat ganti topik, dan satu baris laporan token di akhir.
- Peringatan sesi panjang: saran checkpoint dan sesi baru saat konteks tumbuh 120k token (lalu lagi di +250k dan +400k) atau setelah 30 delegasi. Matikan dengan `ORCH_LONG=off`; atur dengan `ORCH_LONG_TOKENS`, `ORCH_LONG_REPEAT`, `ORCH_LONG_BYTES`, `ORCH_LONG_DELEGATIONS`.
- Pemotongan output: `ORCH_NO_TRIM=1` atau `# notrim` menampilkan output penuh; `ORCH_TRIM_TAIL` dan `ORCH_TRIM_ERRORS` mengatur baris yang disimpan.
- `ORCH_STALE_DAYS` (default 14) mengatur kapan lesson atau checkpoint ditandai stale; `ORCH_STATE_DIR` memindahkan file state hook (default: dir pribadi per user di folder temp OS).
- Baru di 1.17.0: edit kecil dikerjakan langsung oleh sesi utama tanpa delegasi ke `haiku-coder`: maks 2 file dan 30 baris berubah per permintaan (`ORCH_SMALL_FILES`, `ORCH_SMALL_LINES`), jatah dihitung ulang di setiap prompt; tidak berlaku di mode team dan autopilot, NotebookEdit dan edit yang ukurannya tak diketahui tetap ditolak; `ORCH_SMALL_EDIT=off` mengembalikan perilaku lama; daftar lengkap ada di [CHANGELOG.md](CHANGELOG.md).
Release notes per version: see [CHANGELOG.md](CHANGELOG.md).
- Mode orkestrasi aktif otomatis di setiap sesi.

## Maintainers

Layout: the plugin itself lives in `plugin/` (skills, hooks, agents, runtime scripts), and `.claude-plugin/marketplace.json` points at it with `"source": "./plugin"`, so an install copies only that folder (about 225 KB instead of 1.1 MB). Docs, evals, CI and the dev scripts (`scripts/validate.mjs`, `scripts/eval-*.mjs`, `scripts/trace-tokens.mjs`) stay at the repository root; the validator fails if they move into `plugin/` or a plugin component moves back to the root. Try a local change with `claude --plugin-dir plugin`.

Releasing: bump `version` in `plugin/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json` on every release so `claude plugin update` picks it up. Run `node scripts/validate.mjs` before pushing (Node 18+, no dependencies); CI runs the same check on pushes to `main` and on pull requests. Release notes go in `CHANGELOG.md` (add the new `Baru di X.Y.Z` line there after the newest one; the validator requires ascending order); in the README replace the single current `Baru di X.Y.Z` line with the new version.

## License

MIT, see [LICENSE](LICENSE).
