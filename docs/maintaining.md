# Maintaining

## Layout

- The plugin itself lives in `plugin/` (skills, hooks, agents, runtime scripts), and `.claude-plugin/marketplace.json` points at it with `"source": "./plugin"`, so an install copies only that folder (about 225 KB instead of 1.1 MB).
- Docs, evals, CI and the dev scripts (`scripts/validate.mjs`, `scripts/eval-*.mjs`, `scripts/trace-tokens.mjs`) stay at the repository root; the validator fails if they move into `plugin/` or a plugin component moves back to the root.
- Try a local change with `claude --plugin-dir plugin`.

## Releasing

- Bump `version` in `plugin/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json` on every release so `claude plugin update` picks it up.
- Run `node scripts/validate.mjs` before pushing (Node 18+, no dependencies); CI runs the same check on pushes to `main` and on pull requests.
- Release notes go in `CHANGELOG.md` (add the new `Baru di X.Y.Z` line there after the newest one; the validator requires ascending order); in the README replace the single current `Baru di X.Y.Z` line with the new version.

## Evals

- See [../evals/README.md](../evals/README.md).
