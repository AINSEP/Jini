import { spawnSync } from 'node:child_process';

// Baseline: 2026-12-09 release-candidate log, 2,245s of serial workspace tests.
// Keep only the heavy packages here; pnpm assigns every other/new workspace to shard 1.
// Expected test time (excluding install/build): 561s, 562s, 562s, 560s.
const groups = [
  [],
  ['@jini-ai/admin', '@jini-ai/chat', '@jini-ai/infra'],
  ['@jini-ai/cms', '@jini-ai/db', '@jini-ai/daemon', '@jini-ai/core'],
  ['@jini-ai/ui', '@jini-example/minimal-host', '@jini-ai/user-management'],
];

const [shardArg, mode, ...extra] = process.argv.slice(2);
const shard = Number(shardArg);
if (!Number.isInteger(shard) || shard < 1 || shard > groups.length
    || (mode !== undefined && mode !== '--dry-run') || extra.length) {
  throw new Error('Usage: node scripts/workspace-test-shard.mjs <1|2|3|4> [--dry-run]');
}

// Exact-name filters partition pnpm's workspace set without reimplementing workspace discovery.
// Negating the same assignment list makes the default shard the complete complement.
const filters = shard === 1 ? groups.flat().map(name => `!${name}`) : groups[shard - 1];
const args = ['-r', '--workspace-concurrency=1', '--no-bail', '--if-present',
  ...filters.flatMap(name => ['--filter', name]), 'run', 'test'];

if (mode === '--dry-run') {
  console.log(JSON.stringify(args));
} else {
  console.log(`Workspace test shard ${shard}/${groups.length}`);
  const result = spawnSync('pnpm', args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
