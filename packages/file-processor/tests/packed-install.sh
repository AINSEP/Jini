#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# npm pack cannot rewrite workspace: ranges. Stage the built package with pnpm's publish
# manifest first, then repack the actual publish layout with npm for the consumer smoke test.
for pkg in core file-processor; do
  pnpm --dir "$repo/packages/$pkg" pack --pack-destination "$work"
done

stage="$work/stage"
mkdir "$stage"
tar -xzf "$work"/jini-ai-file-processor-*.tgz -C "$stage"
cd "$stage/package"
archive="$(npm pack --ignore-scripts --pack-destination "$work")"

cd "$work"
printf '{"private":true,"type":"module"}\n' > package.json
npm install --ignore-scripts --no-audit --no-fund "$work/$archive" ./jini-ai-core-*.tgz
cp "$repo/packages/file-processor/tests/packed-consumer.mjs" "$repo/packages/file-processor/tests/packed-text.b64" .
node ./packed-consumer.mjs base
npm install --ignore-scripts --no-audit --no-fund unpdf@1.9.1
node ./packed-consumer.mjs read-pdf
npm install --ignore-scripts --no-audit --no-fund pdf-lib@1.17.1
node ./packed-consumer.mjs write-pdf
