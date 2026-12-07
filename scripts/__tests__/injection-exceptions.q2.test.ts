/** Q2 (owner answer 2026-11-15) froze the `sqlite` and `infra` compatibility forwarders and excused their five
 * package edges. The owner's retire order (2026-11-22) deleted both forwarders (RT-1, RT-2), so the gate excuses
 * nothing. An exception for a deleted forwarder must not come back to excuse a re-added one, and the shims' own
 * edges must surface again if anyone restores them. The Canvas exception covers only its public UI helpers.
 * The 2026-12-06 CMS file-processor edge is unrelated to these retired forwarders. */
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
  it('lists only the pinned Canvas and CMS edges, none for the retired forwarders', () => {
    expect(loadExceptions({ root: REPO_ROOT }).filter(entry => entry.target !== 'file-processor').map(({ owner, target, specGlob, kind }) => ({ owner, target, specGlob, kind }))).toEqual([
      { owner: 'canvas', target: 'ui', specGlob: '@jini-ai/ui', kind: 'manifest-peer' },
      { owner: 'canvas', target: 'ui', specGlob: '@jini-ai/ui/canvas-support', kind: undefined },
    ]);
    expect(loadExceptions({ root: REPO_ROOT }).filter(entry => entry.target === 'file-processor')).toEqual([expect.objectContaining({
      owner: 'cms', target: 'file-processor', specGlob: '@jini-ai/file-processor', exact: true,
      files: ['packages/cms/package.json', 'packages/cms/src/fs-files/tool-registrations.ts'],
    })]);
    const text = readFileSync(join(REPO_ROOT, 'scripts', 'injection-exceptions.json'), 'utf8');
    expect(text).toContain('never add one to silence the gate');
  });

  it('rejects CMS format subpaths, other CMS sites and imports from other packages', () => {
    const allowed: Edge = { owner: 'cms', target: 'file-processor', spec: '@jini-ai/file-processor', kind: 'import',
      file: 'packages/cms/src/fs-files/tool-registrations.ts' };
    const denied = [
      { ...allowed, spec: '@jini-ai/file-processor/read/pdf' },
      { ...allowed, file: 'packages/cms/src/other.ts' },
      { ...allowed, owner: 'daemon', file: 'packages/daemon/src/other.ts' },
    ];
    const findings = injectedEdgeFindings({ edges: [allowed, ...denied], exceptions: loadExceptions({ root: REPO_ROOT }),
      presets: new Set(), adapters: new Set() });
    expect(findings.map(({ file, spec }) => [file, spec])).toEqual(denied.map(({ file, spec }) => [file, spec]));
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
