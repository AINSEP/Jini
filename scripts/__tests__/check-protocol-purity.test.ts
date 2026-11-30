import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { checkProtocolPurity } from '../check-protocol-purity.js';

let root: string;
function writeProtocol({ source }: { source: string }, _options = {}): void {
  const file = join(root, 'packages/protocol/src/fixture.ts');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
}
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'jini-protocol-purity-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it('permits the shared core contract re-exports required by published protocol compatibility', async () => {
  writeProtocol({ source: [
    "export * from '@jini-ai/core/contracts/run';",
    "export * from '@jini-ai/core/contracts/run-events';",
    "export * from '@jini-ai/core/contracts/api-errors';",
    "import type { RunProtocolEvent } from '@jini-ai/core/contracts/run-events';",
  ].join('\n') });
  expect(await checkProtocolPurity({ repoRoot: root })).toEqual([]);
});

it.each([
  '@jini-ai/core', '@jini-ai/core/contracts/server', '@jini-ai/core/settings',
  '@jini-ai/core/contracts/run/extra', '@jini-ai/core/contracts/run-events/../server',
  '@jini-ai/daemon', '@jini-ai/registry',
])('still rejects kernel services and other engine packages: %s', async spec => {
  writeProtocol({ source: `export * from '${spec}';` });
  expect(await checkProtocolPurity({ repoRoot: root })).toEqual([{
    rule: 'R3-protocol-purity', file: 'packages/protocol/src/fixture.ts',
    reason: `imports "${spec}" — @jini-ai/protocol may depend only on its shared core contracts`,
  }]);
});

it('permits storage and registry contract compatibility without opening schema or service subpaths', async () => {
  writeProtocol({ source: [
    "export type * from '@jini-ai/core/contracts/event-log';",
    "export type * from '@jini-ai/core/contracts/journal';",
    "export type * from '@jini-ai/core/contracts/registry';",
  ].join('\n') });
  expect(await checkProtocolPurity({ repoRoot: root })).toEqual([]);
});

it.each([
  '@jini-ai/core/contracts/event-log/extra', '@jini-ai/core/contracts/journal/extra',
  '@jini-ai/core/contracts/registry/schemas', '@jini-ai/core/contracts/registry/../server',
])('rejects extended storage and registry subpaths: %s', async spec => {
  writeProtocol({ source: `export * from '${spec}';` });
  expect(await checkProtocolPurity({ repoRoot: root })).toEqual([{
    rule: 'R3-protocol-purity', file: 'packages/protocol/src/fixture.ts',
    reason: `imports "${spec}" — @jini-ai/protocol may depend only on its shared core contracts`,
  }]);
});

it('continues rejecting product-directory imports alongside an allowed contract', async () => {
  writeProtocol({ source: [
    "export * from '@jini-ai/core/contracts/run';",
    "import { product } from '../../../foundry/product.js';",
  ].join('\n') });
  expect(await checkProtocolPurity({ repoRoot: root })).toEqual([{
    rule: 'R3-protocol-purity', file: 'packages/protocol/src/fixture.ts',
    reason: 'relative import "../../../foundry/product.js" resolves into foundry/ — protocol must not depend on OD/product code',
  }]);
});
