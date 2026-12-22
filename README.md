# Claude Orchestrator Skill

[![validate](https://github.com/kele-dev/Claude-Orchestrator-Skill/actions/workflows/validate.yml/badge.svg)](https://github.com/kele-dev/Claude-Orchestrator-Skill/actions/workflows/validate.yml)

Claude Code plugin for token-saving orchestration: the main session plans and verifies, Haiku writes the code, and Sonnet takes over when Haiku gets stuck. The plugin replies in your language.

Runs on Windows, macOS, and Linux.

Bahasa Indonesia: [ringkasan](#ringkasan-bahasa-indonesia)

## How it works

| Role | Model / agent | Job |
| --- | --- | --- |
| Main session | any model (Opus-class recommended) | plans, writes the PRD, delegates, verifies the result |
| Executor | `haiku-coder` | makes the edits and runs the checks from the brief |
| Escalation | `sonnet-dev` | takes tasks Haiku failed or that cannot be split into small ones |
| Reviewer | `opus-reviewer` | reviews large or risky plans and diffs, read-only |
| Planner | `opus-planner` | hard-design PRD and diagnosis when the main session is not Opus-class, read-only |

The main session makes only small edits itself (at most 2 files and 30 changed lines per request) and delegates everything else.

## Installation

Prerequisites:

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

## Commands

Orchestration mode is active automatically in every session.

| Command | What it does |
| --- | --- |
| `/orchestrator:on [<task>]` | turn orchestration on |
| `/orchestrator:off` | turn off for the rest of this session |
| `/orchestrator:team <task>` | parallel lanes that own separate files |
| `/orchestrator:autopilot <task>` | batch after batch until done or a cap is hit |
| `/orchestrator:maestro <task>` | opt-in: Codex writes, Gemini reviews, Claude plans and verifies |
| `/orchestrator:init [--refresh]` | map a new project |
| `/orchestrator:resume [<slug>]` | continue from a checkpoint |
| `/orchestrator:status` | read-only summary |
| `/orchestrator:learn` | manage project lessons |
| `/orchestrator:help` | short list of commands, kill switches and docs |

- `--dry-run` (team/autopilot): see the plan first.
- `budget=<N>k` (on/team/autopilot): stop with status BUDGET once the token budget is reached.
- `commit=batch` (team/autopilot): one local commit per passed wave or batch; never pushed.

Options and caps: [docs/usage.md](docs/usage.md).

## What the hooks do

- Session info: shows the project store, saved lessons and recent checkpoints at session start.
- Edit, review and read guards: limit main-session edits and large reads; turn off with `ORCH_GUARD=off` (edit, review) or `ORCH_READ_GUARD=off` (read).
- Output trim: shortens long Bash/PowerShell output; full output with `ORCH_NO_TRIM=1`.
- Long-session warning: suggests a checkpoint and a new session; turn off with `ORCH_LONG=off`.
- Delegation ledger: records one line per delegation.
- The guards are not a security boundary.
- Without Node 18+ the hooks do nothing; check `Guards: active` in `/orchestrator:status`.

Details: [docs/hooks.md](docs/hooks.md) and [docs/configuration.md](docs/configuration.md).

## Maestro (optional)

`/orchestrator:maestro` is an opt-in mode where Codex writes the code, Gemini reviews it, and Claude plans and verifies. Your code is sent to OpenAI (Codex) and Google (Gemini through Antigravity CLI). Setup, requirements and privacy details: [docs/usage.md](docs/usage.md#maestro).

## Documentation

- [Usage](docs/usage.md)
- [Hooks](docs/hooks.md)
- [Configuration](docs/configuration.md)
- [Changelog](CHANGELOG.md)
- [Security](SECURITY.md)
- [Maintaining](docs/maintaining.md)

## Moving from the old installer version

If you previously installed via `install.ps1`, delete `haiku-coder.md`, `sonnet-dev.md`, and `opus-reviewer.md` from `~/.claude/agents/`, the folder `~/.claude/skills/orkestrator/`, and the `BEGIN/END:orkestrasi` block in `~/.claude/CLAUDE.md`.

## Ringkasan (Bahasa Indonesia)

Plugin ini membalas dalam bahasa pengguna; mode orkestrasi aktif otomatis di setiap sesi.

### Pasang

- Pasang: `claude plugin install orchestrator --marketplace kele-dev/Claude-Orchestrator-Skill`
- Prasyarat: Node 18+ di PATH, git 2.31+, bash (Git Bash di Windows); setelah update buka sesi baru; uninstall tidak menghapus ~/.claude/orchestrator/.

### Perintah

| Perintah | Fungsi |
| --- | --- |
| `/orchestrator:on`, `/orchestrator:off` | aktifkan; matikan untuk sesi ini |
| `/orchestrator:team <tugas>` | mode paralel, maks 3 lane, 2 putaran fix per lane |
| `/orchestrator:autopilot <tugas>` | mode otomatis, maks 5 batch, 2 putaran fix per batch |
| `/orchestrator:maestro setup`, lalu `/orchestrator:maestro on` | mode opsional: Codex menulis, Gemini mereview, Claude merencanakan dan memverifikasi (kode dikirim ke OpenAI dan Google); matikan dengan `/orchestrator:maestro off` |
| `/orchestrator:init`, `/orchestrator:resume <slug>` | petakan proyek (learned-map); lanjutkan dari checkpoint |
| `/orchestrator:status`, `/orchestrator:help` | ringkasan read-only; daftar singkat perintah dan kill switch |
| `/orchestrator:learn list` | lihat lesson (maks 3 disimpan per tugas); `prune` untuk merapikan |

`--dry-run` menampilkan rencana dulu; `budget=<N>k` membatasi token; `commit=batch` membuat satu commit lokal per wave/batch yang lulus (tidak di-push). Batas putaran fix naik otomatis (maks 4) hanya selama ada kemajuan.

### Hook dan pengaman

- Edit guard: sesi utama hanya boleh edit kecil (maks 2 file, 30 baris berubah per permintaan); matikan dengan `/orchestrator:off` atau `ORCH_GUARD=off`. Guard bukan batas keamanan; penulisan lewat shell tidak dicek.
- Kill switch lain: `ORCH_READ_GUARD=off` (read guard), `ORCH_NO_TRIM=1` atau `# notrim` (output penuh), `ORCH_LONG=off` (peringatan sesi panjang).
- Tanpa Node, guard mati diam-diam: cek `Guards: active` di `/orchestrator:status`.

### Data dan dokumentasi

- Lokasi data: lessons, checkpoint dan `verify.sh` disimpan per project di `~/.claude/orchestrator/<project-key>/`, dipakai bersama semua worktree, tidak pernah di-commit.
- Detail: [usage](docs/usage.md), [hooks](docs/hooks.md), [konfigurasi](docs/configuration.md), [CHANGELOG.md](CHANGELOG.md).
- Baru di 1.17.1: plugin pindah ke folder `plugin/`, sehingga instalasi hanya menyalin plugin (43 file, sekitar 225 KB), bukan seluruh repo; cara update tetap sama; `/orchestrator:init` hanya berjalan atas perintah atau persetujuan pengguna; penolakan rutin dari guard tidak lagi dijelaskan panjang ke pengguna; teks instruksi yang usang, bertentangan, atau ganda dirapikan; daftar lengkap ada di [CHANGELOG.md](CHANGELOG.md).

## License

MIT, see [LICENSE](LICENSE).
