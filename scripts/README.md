# Repository scripts

## Local artifact cleanup

Use Node 22 or later and Git. Run the same script from the Jini checkout for each app. Substitute your checkout paths as needed.

| Checkout | Preview command |
| --- | --- |
| Jini | `node scripts/clean-local-artifacts.mjs --repo .` |
| Tovu | `node scripts/clean-local-artifacts.mjs --repo ../Tovu` |
| Open-Marketing | `node scripts/clean-local-artifacts.mjs --repo ../Open-Marketing` |
| Jenzi | `node scripts/clean-local-artifacts.mjs --repo ../Jenzi` |
| DoItForMe | `node scripts/clean-local-artifacts.mjs --repo ../DoItForMe` |
| Sanaa Studio | `node scripts/clean-local-artifacts.mjs --repo "../Sanaa Studio"` |

Preview weekly, review the notes list, and import any lessons into the bug catalog. Once the related sessions have ended, repeat the command with `--apply`. The default and `--dry-run` both preview. Add `--json` for paths, errors, and category totals on stdout. The notes list also goes to stderr before cleanup in JSON mode.

The script inspects `ADS-memory/.local-artifacts/` and `.artifacts/`. It uses the newest file in each clone or cache and retains clones, `node_modules`, `dist`, and `.turbo` for three days. It retains screenshots and videos for 14 days and notes for 30 days. Clones are treated as units. In retained checkouts, the script only considers generated cache directories with no tracked contents. File sizes in the summary are logical bytes.

Before removing a stale clone with local work, the script writes a patch under `<repo>/../jini-backups/artifact-salvage-YYYY-MM-DD/`. It uses local remote-tracking refs to identify commits for salvage and includes staged, working-tree, and non-ignored untracked changes. The first section contains the commit series for `git am`. Apply the labeled working-tree and untracked sections to the original HEAD with `git apply`. The index section, when present, is a separate patch for `git apply --cached` against that same HEAD. Preserve any ignored files you need before applying cleanup.

If Git cannot represent the local work with patches, the cleanup reports an error and preserves the clone for manual backup. This includes linked worktrees, unpublished merges, stashes, and interrupted Git operations. Use the error's path to identify the affected copy.
