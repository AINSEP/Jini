#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")/.."

# Managed runners already supply Node. Use npm's per-user cache so setup
# leaves the runner's Node binary and global package prefix alone.
package_manager=$(node -p 'require("./package.json").packageManager')
pnpm_bin=$(npm exec --yes --package="$package_manager" -- sh -c 'command -v pnpm')

# Run outside npm exec so nested npx commands resolve their own packages.
export PATH="$(dirname "$pnpm_bin"):$PATH"
"$pnpm_bin" install --frozen-lockfile
"$pnpm_bin" -r --if-present build
