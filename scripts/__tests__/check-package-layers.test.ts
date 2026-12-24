import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkPackageLayers } from '../check-package-layers.js';

describe.each([
  { owner: 'mcp', target: 'daemon', leaf: 'live-chat/node', source: 'src/server/mailbox.ts', layer: 4, targetLayer: 4 },
  { owner: 'agent-runtime', target: 'integrations', leaf: 'media-providers/catalog', source: 'src/model-discovery-adapters.ts', layer: 3, targetLayer: 4 },
  { owner: 'db', target: 'platform', leaf: 'secrets/credential-sets/contracts', source: 'src/secrets-vault/repo.sql.ts', layer: 2, targetLayer: 2 },
])('$owner reviewed leaf edge', ({ owner, target, leaf, source, layer, targetLayer }) => {
  let root: string;
  const targetPackage = `@jini-ai/${target}`;
  const spec = `${targetPackage}/${leaf}`;

  /** Write isolated source/manifests; never modify the shared workspace fixture owners. */
  function write(required: { file: string; content: string }, _options: Record<string, never> = {}): void {
    const path = join(root, required.file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, required.content);
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'jini-leaf-layer-test-'));
    write({ file: `packages/${owner}/package.json`, content: JSON.stringify({
      name: `@jini-ai/${owner}`, dependencies: { [targetPackage]: '*' },
    }) });
    write({ file: `packages/${target}/package.json`, content: JSON.stringify({ name: targetPackage }) });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('permits the corresponding manifest declaration alone', () => {
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([]);
  });

  it('permits an optional peer declaration and the exact production leaf', () => {
    write({ file: `packages/${owner}/package.json`, content: JSON.stringify({
      name: `@jini-ai/${owner}`, peerDependencies: { [targetPackage]: '*' },
      peerDependenciesMeta: { [targetPackage]: { optional: true } },
    }) });
    write({ file: `packages/${owner}/${source}`, content: `import { X } from '${spec}';` });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([]);
  });

  it.each(['import type { X } from', 'export { X } from', 'const x = import', 'const x = require'])
    ('permits only the reviewed file and leaf with %s', syntax => {
      const content = syntax.endsWith('from') ? `${syntax} '${spec}';` : `${syntax}('${spec}');`;
      write({ file: `packages/${owner}/${source}`, content });
      expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([]);
    });

  it.each(['', '/parent', '/service', '/dispatch', '/src/private', '/../contracts'])
    ('blocks the root and other subpaths: %s', suffix => {
      const parent = spec.slice(0, spec.lastIndexOf('/'));
      const blocked = suffix === '/parent' ? parent : suffix ? `${parent}${suffix}` : targetPackage;
      write({ file: `packages/${owner}/${source}`, content: `import { X } from '${blocked}';` });
      expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([{
        rule: 'L1-layer-edge', file: `packages/${owner}/${source}`,
        reason: `${owner} → ${blocked}: L${layer} cannot depend on L${targetLayer}`,
      }]);
    });

  it('checks a disallowed sibling even alongside an allowed import', () => {
    const sibling = `packages/${owner}/src/sibling.ts`;
    write({ file: `packages/${owner}/${source}`, content: `import { X } from '${spec}';` });
    write({ file: sibling, content: `const x = import('${spec}');` });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([{
      rule: 'L1-layer-edge', file: sibling,
      reason: `${owner} → ${spec}: L${layer} cannot depend on L${targetLayer}`,
    }]);
  });

  it('does not permit another package to use the reviewed file and leaf', () => {
    const file = `packages/observability/${source}`;
    write({ file: 'packages/observability/package.json', content: JSON.stringify({
      name: '@jini-ai/observability', dependencies: { [targetPackage]: '*' },
    }) });
    write({ file, content: `import { X } from '${spec}';` });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([{
      rule: 'L1-layer-edge', file: 'packages/observability/package.json',
      reason: `observability → ${targetPackage}: L2 cannot depend on L${targetLayer}`,
    }, {
      rule: 'L1-layer-edge', file,
      reason: `observability → ${spec}: L2 cannot depend on L${targetLayer}`,
    }]);
  });

  it('does not exempt undeclared production imports', () => {
    write({ file: `packages/${owner}/package.json`, content: JSON.stringify({ name: `@jini-ai/${owner}` }) });
    write({ file: `packages/${owner}/${source}`, content: `import { X } from '${spec}';` });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([{
      rule: 'L3-undeclared-edge', file: `packages/${owner}/${source}`,
      reason: `${owner} → ${spec}: production import must be a dependency or peerDependency`,
    }]);
  });
});

describe('production dependency declarations', () => {
  let root: string;

  function write(required: { file: string; content: string }, _options: Record<string, never> = {}): void {
    const path = join(root, required.file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, required.content);
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'jini-production-layer-test-'));
    write({ file: 'packages/ui/package.json', content: JSON.stringify({ name: '@jini-ai/ui' }) });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('rejects undeclared production inputs', () => {
    const owner = 'commerce';
    write({ file: `packages/${owner}/package.json`, content: JSON.stringify({
      name: `@jini-ai/${owner}`, private: true,
      devDependencies: { '@jini-ai/ui': '*' },
    }) });
    write({ file: `packages/${owner}/src/input.ts`, content: "import { Spec } from '@jini-ai/ui/charts';" });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([{
      rule: 'L3-undeclared-edge', file: `packages/${owner}/src/input.ts`,
      reason: `${owner} → @jini-ai/ui/charts: production import must be a dependency or peerDependency`,
    }]);
  });
});

describe('user-management optional admin integration layer exception', () => {
  let root: string;

  function write(required: { file: string; content: string }, _optional: Record<string, never> = {}): void {
    const path = join(root, required.file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, required.content);
  }

  function userManifest(
    required: { optional: boolean },
    optional: { dependencies?: Record<string, string> } = {},
  ): void {
    write({ file: 'packages/user-management/package.json', content: JSON.stringify({
      name: '@jini-ai/user-management',
      dependencies: optional.dependencies,
      peerDependencies: { '@jini-ai/admin': '*', '@jini-ai/ui': '*' },
      peerDependenciesMeta: {
        '@jini-ai/admin': { optional: required.optional },
        '@jini-ai/ui': { optional: true },
      },
    }) });
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'jini-admin-layer-test-'));
    userManifest({ optional: true });
    write({ file: 'packages/admin/package.json', content: JSON.stringify({
      name: '@jini-ai/admin', exports: {
        '.': './dist/core/index.js',
        './core/module': { types: './dist/core/module/index.d.ts', import: './dist/core/module/index.js' },
        './react/shell': './dist/react/shell/index.js',
        './contracts/*': './dist/contracts/*.js',
        './contracts/private': null,
        './disabled': null,
      },
    }) });
    write({ file: 'packages/ui/package.json', content: JSON.stringify({ name: '@jini-ai/ui' }) });
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  // Regression: roles.module and its nested React hooks use the public module API.
  it.each([
    ['src/admin/roles.module.ts', "import type { Module } from '@jini-ai/admin/core/module';"],
    ['src/admin/react/hooks/binding.ts', "export { Module } from '@jini-ai/admin/core/module';"],
    ['src/admin/root.ts', "import { Module } from '@jini-ai/admin';"],
    ['src/admin/dynamic.ts', "const shell = import('@jini-ai/admin/react/shell');"],
    ['src/admin/require.cts', "const shell = require('@jini-ai/admin/react/shell');"],
    ['src/admin/contract.ts', "import type { Contract } from '@jini-ai/admin/contracts/entities';"],
  ])('allows public optional admin entry in %s', (file, content) => {
    write({ file: `packages/user-management/${file}`, content });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([]);
  });

  it.each(['src/server/service.ts', 'src/core/model.ts', 'src/index.ts', 'src/administer/service.ts'])
    ('keeps public admin imports blocked outside the admin subtree: %s', file => {
      write({ file: `packages/user-management/${file}`, content: "import { Module } from '@jini-ai/admin/core/module';" });
      expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([{
        rule: 'L1-layer-edge', file: `packages/user-management/${file}`,
        reason: 'user-management → @jini-ai/admin/core/module: L4 cannot depend on L5',
      }]);
    });

  it.each([
    '@jini-ai/admin/src/core/module', '@jini-ai/admin/dist/core/module',
    '@jini-ai/admin/core/private', '@jini-ai/admin/disabled',
    '@jini-ai/admin/contracts/private', '@jini-ai/admin/contracts/../private',
  ])('keeps private or disabled admin path blocked: %s', spec => {
    write({ file: 'packages/user-management/src/admin/private.ts', content: `import { X } from '${spec}';` });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([{
      rule: 'L1-layer-edge', file: 'packages/user-management/src/admin/private.ts',
      reason: `user-management → ${spec}: L4 cannot depend on L5`,
    }]);
  });

  it('does not extend the admin subtree exception to another L5 peer', () => {
    write({ file: 'packages/user-management/src/admin/ui.ts', content: "import { X } from '@jini-ai/ui';" });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([{
      rule: 'L1-layer-edge', file: 'packages/user-management/src/admin/ui.ts',
      reason: 'user-management → @jini-ai/ui: L4 cannot depend on L5',
    }]);
  });

  it('allows required admin peers within the same approved adapter boundary', () => {
    userManifest({ optional: false });
    write({ file: 'packages/user-management/src/admin/roles.ts', content: "import { X } from '@jini-ai/admin/core/module';" });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([]);
  });

  it('still rejects a required dependency even alongside the optional peer', () => {
    userManifest({ optional: true }, { dependencies: { '@jini-ai/admin': '*' } });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([{
      rule: 'L1-layer-edge', file: 'packages/user-management/package.json',
      reason: 'user-management → @jini-ai/admin: L4 cannot depend on L5',
    }]);
  });

  it('preserves the existing optional React integration exception', () => {
    write({ file: 'packages/user-management/src/react/roles.ts', content: "import { X } from '@jini-ai/admin/core/module'; import { Y } from '@jini-ai/ui';" });
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([]);
  });
});

describe('packaged payload peers keep the runtime source boundary', () => {
  let root: string;
  function manifest(optional = true, dependency = false): void {
    const peers = { '@jini-ai/cms': '*', '@jini-ai/commerce': '*' };
    writeFileSync(join(root, 'packages/agent-plugins/package.json'), JSON.stringify({
      name: '@jini-ai/agent-plugins',
      jini: { kind: 'plugin-packaging', optionalPeers: {
        '@jini-ai/cms': 'opt-in: Cloudflare form evidence adapter',
        '@jini-ai/commerce': 'opt-in: commerce server entry',
      } },
      ...(dependency ? { dependencies: peers } : { peerDependencies: peers }),
      peerDependenciesMeta: { '@jini-ai/cms': { optional }, '@jini-ai/commerce': { optional } },
    }));
  }
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'jini-payload-peer-test-'));
    for (const name of ['agent-plugins', 'cms', 'commerce']) {
      mkdirSync(join(root, `packages/${name}/src`), { recursive: true });
      writeFileSync(join(root, `packages/${name}/package.json`), JSON.stringify({ name: `@jini-ai/${name}` }));
    }
    manifest();
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('permits only the documented optional payload peer declarations', () => {
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toEqual([]);
  });
  it.each(['@jini-ai/cms', '@jini-ai/cms/forms', '@jini-ai/commerce', '@jini-ai/commerce/payments/kernel'])
    ('still rejects an upward runtime source import of %s', spec => {
      writeFileSync(join(root, 'packages/agent-plugins/src/index.ts'), `import { X } from '${spec}';`);
      expect(checkPackageLayers({ repoRoot: root }, { injection: false }).map(finding => finding.file)).toEqual(['packages/agent-plugins/src/index.ts']);
    });
  it('keeps direct dependencies blocked', () => {
    manifest(true, true);
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toHaveLength(2);
  });
  it('keeps required peer declarations blocked', () => {
    manifest(false);
    expect(checkPackageLayers({ repoRoot: root }, { injection: false })).toHaveLength(2);
  });
});

describe('admin reaches ui only through its kit', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'jini-admin-ui-layer-test-'));
    for (const name of ['admin', 'ui']) {
      mkdirSync(join(root, 'packages', name), { recursive: true });
      writeFileSync(join(root, 'packages', name, 'package.json'), JSON.stringify({ name: `@jini-ai/${name}`, ...(name === 'admin' ? { dependencies: { '@jini-ai/ui': '*' } } : {}) }));
    }
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('no longer treats admin → ui as an approved same-layer edge', () => {
    mkdirSync(join(root, 'packages/admin/src'), { recursive: true });
    writeFileSync(join(root, 'packages/admin/src/theme.ts'), "import { applyAdminTheme } from '@jini-ai/ui/theme';");
    const violations = checkPackageLayers({ repoRoot: root }, { injection: false });
    expect(violations.map(violation => violation.rule)).toContain('L1-layer-edge');
    expect(violations.some(violation => violation.reason.startsWith('admin → @jini-ai/ui'))).toBe(true);
  });
});
