#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")/.."

# Managed runners already supply Node. Use npm's per-user cache so setup
# leaves the runner's Node binary and global package prefix alone.
package_manager=$(node -p 'require("./package.json").packageManager')
npm exec --yes --package="$package_manager" -- pnpm install --frozen-lockfile
npm exec --yes --package="$package_manager" -- pnpm -r --if-present build
