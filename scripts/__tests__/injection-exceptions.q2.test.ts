/** Q2 (owner answer 2026-11-15) froze the `sqlite` and `infra` compatibility forwarders and excused their five
 * package edges. The owner's retire order (2026-11-22) deleted both forwarders (RT-1, RT-2), so the gate excuses
 * nothing. An exception for a deleted forwarder must not come back to excuse a re-added one, and the shims' own
 * edges must surface again if anyone restores them. The Canvas exception covers only its public UI helpers. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkPackageLayers } from '../check-package-layers.js';
import { loadDebt, loadExceptions } from '../lib/injection-debt.js';
import { injectedEdgeFindings, type Edge } from '../lib/injection-edges.js';
import { collectInjectionFindings } from '../lib/injection-gate.js';
import { sourcePackages } from '../lib/package-sources.js';
import { REPO_ROOT } from '../lib/walk-imports.js';

const COPIED = ['core', 'protocol', 'db', 'infra'];
const L5 = 'L5-injected-edge';
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jini-q2-exceptions-'));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'injection-exceptions.json'), JSON.stringify({ exceptions: [] }));
  for (const name of COPIED) {
    mkdirSync(join(root, 'packages', name), { recursive: true });
    cpSync(join(REPO_ROOT, 'packages', name, 'package.json'), join(root, 'packages', name, 'package.json'));
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('Q2 forwarders retired from scripts/injection-exceptions.json', () => {
  it('does not revive either retired forwarder exception or permit unreviewed exceptions', () => {
    expect(loadExceptions({ root: REPO_ROOT }).map(({ owner, target, specGlob, kind }) => ({ owner, target, specGlob, kind }))).toEqual([
      { owner: 'agent-harness', target: 'agent-runtime', specGlob: '@jini-ai/agent-runtime', kind: 'manifest-dependencies' },
      { owner: 'agent-harness', target: 'agent-runtime', specGlob: '@jini-ai/agent-runtime/harness-hooks', kind: 'import' },
      { owner: 'agent-harness', target: 'platform', specGlob: '@jini-ai/platform', kind: 'manifest-dependencies' },
      { owner: 'canvas', target: 'ui', specGlob: '@jini-ai/ui', kind: 'manifest-peer' },
      { owner: 'canvas', target: 'ui', specGlob: '@jini-ai/ui/canvas-support', kind: undefined },
      { owner: 'daemon', target: 'http-kit', specGlob: '@jini-ai/http-kit', kind: 'manifest-dependencies' },
      { owner: 'daemon', target: 'http-kit', specGlob: '@jini-ai/http-kit/health', kind: 'import' },
      { owner: 'admin', target: 'agentic', specGlob: '@jini-ai/agentic', kind: 'manifest-peer' },
      { owner: 'admin', target: 'agentic', specGlob: '@jini-ai/agentic/core', kind: 'import' },
      { owner: 'admin', target: 'agentic', specGlob: '@jini-ai/agentic/dom', kind: 'type-import' },
      { owner: 'chat', target: 'agent-runtime', specGlob: '@jini-ai/agent-runtime', kind: 'manifest-dependencies' },
      { owner: 'chat', target: 'ui', specGlob: '@jini-ai/ui', kind: 'manifest-peer' },
      { owner: 'integrations', target: 'platform', specGlob: '@jini-ai/platform', kind: 'manifest-dependencies' },
      { owner: 'user-management', target: 'ui-kit', specGlob: '@jini-ai/ui-kit', kind: 'manifest-peer' },
      { owner: 'server', target: 'chat', specGlob: '@jini-ai/chat', kind: 'manifest-peer' },
      { owner: 'connectors', target: 'mcp', specGlob: '@jini-ai/mcp', kind: 'manifest-peer' },
      { owner: 'connectors', target: 'mcp', specGlob: '@jini-ai/mcp/federation/hosted', kind: undefined },
      { owner: 'mcp', target: 'daemon', specGlob: '@jini-ai/daemon', kind: 'manifest-peer' },
      { owner: 'mcp', target: 'daemon', specGlob: '@jini-ai/daemon/live-chat/node', kind: 'dynamic' },
    ]);
    const text = readFileSync(join(REPO_ROOT, 'scripts', 'injection-exceptions.json'), 'utf8');
    expect(text).toContain('never add one to silence the gate');
  });

  it('limits the approved connectors-to-MCP edges to the optional peer and hosted entry', () => {
    const peer: Edge = { owner: 'connectors', target: 'mcp', spec: '@jini-ai/mcp',
      kind: 'manifest-peer', file: 'packages/connectors/package.json' };
    const hosted: Edge = { ...peer, spec: '@jini-ai/mcp/federation/hosted',
      kind: 'import', file: 'packages/connectors/src/mcp/installer.ts' };
    const findings = injectedEdgeFindings({
      edges: [peer, hosted, { ...hosted, kind: 'type-import' }, { ...peer, kind: 'manifest-dependencies' },
        { ...hosted, spec: peer.spec }, { ...hosted, spec: '@jini-ai/mcp/federation' }],
      exceptions: loadExceptions({ root: REPO_ROOT }), presets: new Set(), adapters: new Set(),
    });
    expect(findings.map(({ spec, kind }) => ({ spec, kind }))).toEqual([
      { spec: peer.spec, kind: 'manifest-dependencies' },
      { spec: peer.spec, kind: 'import' },
      { spec: '@jini-ai/mcp/federation', kind: 'import' },
    ]);
  });

  it('allows the MCP mailbox load without granting general daemon access', () => {
    const leaf: Edge = { owner: 'mcp', target: 'daemon', spec: '@jini-ai/daemon/live-chat/node',
      kind: 'dynamic', file: 'packages/mcp/src/server/mailbox.ts' };
    const peer = { ...leaf, spec: '@jini-ai/daemon', kind: 'manifest-peer', file: 'packages/mcp/package.json' };
    const findings = injectedEdgeFindings({
      edges: [leaf, peer, { ...peer, kind: 'manifest-dependencies' }, { ...leaf, kind: 'import' },
        { ...leaf, spec: '@jini-ai/daemon/host' }],
      exceptions: loadExceptions({ root: REPO_ROOT }), presets: new Set(), adapters: new Set(),
    });
    expect(findings.map(({ spec }) => spec)).toEqual(['@jini-ai/daemon', leaf.spec, '@jini-ai/daemon/host']);
  });

  it('allows only the health runtime entry for the daemon HTTP Kit dependency', () => {
    const leaf: Edge = { owner: 'daemon', target: 'http-kit', spec: '@jini-ai/http-kit/health', kind: 'import', file: 'packages/daemon/src/http/health.ts' };
    const findings = injectedEdgeFindings({
      edges: [
        leaf,
        { ...leaf, spec: '@jini-ai/http-kit', kind: 'manifest-dependencies', file: 'packages/daemon/package.json' },
        { ...leaf, spec: '@jini-ai/http-kit' },
        { ...leaf, spec: '@jini-ai/http-kit/node-listener' },
      ],
      exceptions: loadExceptions({ root: REPO_ROOT }), presets: new Set(), adapters: new Set(),
    });
    expect(findings.map(({ spec }) => spec)).toEqual(['@jini-ai/http-kit', '@jini-ai/http-kit/node-listener']);
  });

  it.each([
    ['chat', 'agent-runtime', 'manifest-dependencies'], ['chat', 'ui', 'manifest-peer'],
    ['integrations', 'platform', 'manifest-dependencies'], ['user-management', 'ui-kit', 'manifest-peer'],
  ] as const)('allows only the approved manifest edge for %s → %s', (owner, target, kind) => {
    const spec = `@jini-ai/${target}`;
    const manifest: Edge = { owner, target, spec, kind, file: `packages/${owner}/package.json` };
    const source: Edge = { ...manifest, kind: 'import', file: `packages/${owner}/src/new.ts` };
    const findings = injectedEdgeFindings({
      edges: [manifest, source],
      exceptions: loadExceptions({ root: REPO_ROOT }), presets: new Set(), adapters: new Set(),
    });
    expect(findings.map(({ file }) => file)).toEqual([source.file]);
  });

  it('allows Chat as an opt-in peer for the Server legacy SQLite adapter only', () => {
    const peer: Edge = { owner: 'server', target: 'chat', spec: '@jini-ai/chat', kind: 'manifest-peer', file: 'packages/server/package.json' };
    const findings = injectedEdgeFindings({
      edges: [peer, { ...peer, kind: 'manifest-dependencies' }, { ...peer, kind: 'import', file: 'packages/server/src/new.ts' }],
      exceptions: loadExceptions({ root: REPO_ROOT }), presets: new Set(), adapters: new Set(),
    });
    expect(findings.map(({ kind }) => kind)).toEqual(['manifest-dependencies', 'import']);
  });

  it('keeps no sqlite or infra allowance in the debt baseline', () => {
    expect(loadDebt({ root: REPO_ROOT }).filter(entry => /^packages\/(sqlite|infra)\//.test(entry.file))).toEqual([]);
  });

  it('leaves no workspace, shim source or surface baseline for either retired forwarder', () => {
    expect(existsSync(join(REPO_ROOT, 'packages', 'sqlite'))).toBe(false);
    expect(existsSync(join(REPO_ROOT, 'api-baseline', 'jini-ai__sqlite.json'))).toBe(false);
    expect(existsSync(join(REPO_ROOT, 'packages', 'infra', 'src', 'db'))).toBe(false);
  });

  it('surfaces a re-added infra db shim as an L5 edge now that no exception excuses it', () => {
    const shimFile = 'packages/infra/src/db/sqlite/index.ts';
    const shim = join(root, ...shimFile.split('/'));
    mkdirSync(dirname(shim), { recursive: true });
    writeFileSync(shim, "export { openSqliteConnection } from '@jini-ai/db/sqlite';\n");
    const manifest = JSON.parse(readFileSync(join(root, 'packages', 'infra', 'package.json'), 'utf8'));
    manifest.peerDependencies = { '@jini-ai/db': '^0.7.0' };
    writeFileSync(join(root, 'packages', 'infra', 'package.json'), JSON.stringify(manifest));
    const found = checkPackageLayers({ repoRoot: root }, { warn: () => undefined, debtBase: () => null })
      .filter(violation => violation.rule === L5 && violation.file.startsWith('packages/infra/'));
    // The manifest peer is forbidden on its own, so a bare count would stay green if the scanner
    // missed the shim's re-export. Pin the source edge itself: its file, its specifier, its kind.
    expect(found).toContainEqual(expect.objectContaining({ rule: L5, file: shimFile, reason: expect.stringContaining('→ @jini-ai/db/sqlite') }));
    const findings = collectInjectionFindings({ root, packages: sourcePackages({ packagesDir: join(root, 'packages') }) });
    expect(findings).toContainEqual(expect.objectContaining({ rule: L5, file: shimFile, spec: '@jini-ai/db/sqlite', kind: 'export-from' }));
  });
});
