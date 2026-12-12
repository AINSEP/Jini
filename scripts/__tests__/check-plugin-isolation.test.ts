import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertAgentPluginSubpathExports, assertPluginBundleIsolation, assertPluginPackageIsolation, isProviderLibraryModule,
  type PluginIsolationManifest,
} from '../check-plugin-isolation.js';

const name = '@jini-ai/plugin-analytics-posthog';
const pluginIds = ['analytics-posthog', 'observability-sentry', 'payments-stripe', 'slide-design', 'ui-ux-design'];
const docs = ['package/package.json', 'package/README.md', 'package/LICENSE', 'package/NOTICE'];
const ownPayload = 'package/plugins/analytics-posthog/0.6.17/server/index.mjs';
const check = (manifest: PluginIsolationManifest, packedPaths = [...docs, ownPayload]) =>
  assertPluginPackageIsolation({ manifest, packedPaths, pluginIds });

describe('plugin package installation isolation', () => {
  it.each(['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'])(
    'rejects a sibling in %s, even when optional peer metadata marks it optional', field => {
      const manifest = { name, [field]: { '@jini-ai/plugin-payments-stripe': '^0.6.17' },
        peerDependenciesMeta: { '@jini-ai/plugin-payments-stripe': { optional: true } } };
      expect(() => check(manifest)).toThrow(
        `${name}: forbidden plugin dependency @jini-ai/plugin-payments-stripe: ^0.6.17`);
    });

  it.each(['bundledDependencies', 'bundleDependencies'])('rejects undeclared bundled siblings in %s', field => {
    expect(() => check({ name, [field]: ['@jini-ai/plugin-observability-sentry'] })).toThrow('forbidden plugin dependency');
  });

  it.each(['npm:@jini-ai/plugin-payments-stripe@^0.6.17', 'workspace:@jini-ai/plugin-payments-stripe@*'])(
    'rejects an alias hiding a sibling: %s', specifier => {
      expect(() => check({ name, dependencies: { innocent: specifier } })).toThrow(`forbidden plugin dependency innocent: ${specifier}`);
    });

  it.each(['file:../innocent', 'link:../innocent', 'portal:../innocent', 'workspace:../innocent'])(
    'resolves local dependency identity rather than trusting its directory: %s', specifier => {
      expect(() => assertPluginPackageIsolation({ manifest: { name, devDependencies: { innocent: specifier } },
        packedPaths: [ownPayload], pluginIds }, {
        resolveLocalDependency: input => {
          expect(input).toEqual({ name: 'innocent', specifier });
          return '@jini-ai/plugin-payments-stripe';
        },
      })).toThrow('forbidden local plugin dependency innocent: @jini-ai/plugin-payments-stripe');
    });

  it('fails closed when local dependency identity cannot be resolved', () => {
    expect(() => check({ name, dependencies: { innocent: 'file:../innocent' } })).toThrow('unresolved local dependency innocent');
  });

  it('accepts contract dependencies and retained own licenses/browser assets', () => {
    expect(() => check({ name, devDependencies: { '@jini-ai/analytics': 'workspace:^' }, bundledDependencies: true }, [
      ...docs, ownPayload, 'package/plugins/analytics-posthog/0.6.17/server/posthog.js',
      'package/plugins/analytics-posthog/0.6.17/licenses/posthog-node/LICENSE',
    ])).not.toThrow();
  });

  it('accepts a locally resolved neutral contract', () => {
    expect(() => assertPluginPackageIsolation({ manifest: { name, devDependencies: { contract: 'file:../contract' } },
      packedPaths: [ownPayload], pluginIds }, { resolveLocalDependency: () => '@jini-ai/analytics' })).not.toThrow();
  });

  it.each(['@jini-ai/plugin-catalog', '@jini-ai/provider-plugins'])(
    'rejects a plugin dependency on the distribution/catalog workspace %s', dependency => {
      expect(() => check({ name, dependencies: { [dependency]: '^0.6.17' } })).toThrow('forbidden plugin dependency');
    });

  it.each(['plugins/payments-stripe/0.6.17/server/index.mjs', 'ui-ux-design/skills/design/SKILL.md',
    'plugins/analytics-posthog/0.6.17/server/plugins/payments-stripe/0.6.17/server/index.mjs',
    'plugins/analytics-posthog/0.6.17/server/plugins/future-plugin/1.0.0/server/index.mjs'])(
    'rejects sibling payloads despite the manifest allowlist: %s', path => {
      const manifest = { name, files: ['plugins/analytics-posthog'] };
      expect(() => check(manifest, [...docs, ownPayload, `package/${path}`]))
        .toThrow(`another plugin's payload in ${path}`);
    });

  it('rejects an unknown sibling ID, sources, maps and nested dependencies outside the chosen payload', () => {
    for (const path of ['plugins/future-plugin/1.0.0/server/index.mjs', 'src/index.ts', 'index.mjs.map', 'node_modules/vendor/index.js']) {
      expect(() => check({ name }, [ownPayload, path])).toThrow(`unexpected packed file ${path}`);
    }
  });

  it.each(['dist/render/banner.js', 'dist/vercel/index.js'])(
    'a core package library folder that shares a plugin id is not a payload: %s', path => {
      expect(() => assertPluginPackageIsolation({ manifest: { name: '@jini-ai/cookie-consent' }, packedPaths: [...docs, `package/${path}`],
        pluginIds: [...pluginIds, 'render', 'vercel'] })).not.toThrow();
    });

  it.each(['ui-ux-design/skills/design/SKILL.md', 'plugins/payments-stripe/0.6.17/server/index.mjs',
    'dist/vendor/future-plugin/jini.plugin.json', 'dist/content/future-agent/plugin.json',
    'plugins/future-plugin/1.0.0/server/index.mjs'])(
    'rejects plugin payloads published by a core package: %s', path => {
      expect(() => check({ name: '@jini-ai/core' }, [...docs, `package/${path}`])).toThrow(path);
    });

  it('retired agent wrappers own no agent payload roots', () => {
    expect(() => check({ name: '@jini-ai/plugin-ui-ux-design' }, [...docs, 'package/ui-ux-design/plugin.json'])).toThrow('unexpected packed file');
    expect(() => check({ name: '@jini-ai/plugin-ui-ux-design' }, [...docs, 'package/slide-design/plugin.json'])).toThrow("another plugin's payload");
    // slide-design ships only as an @jini-ai/agent-plugins subpath, so a package under its old name owns no payload root.
    expect(() => check({ name: '@jini-ai/plugin-slide-design' }, [...docs, 'package/slide-design/skills/slide-design/SKILL.md']))
      .toThrow('unexpected packed file');
  });

  it('rejects provider assets bundled with the agent plugin', () => {
    expect(() => check({ name: '@jini-ai/plugin-ui-ux-design' }, [...docs, ownPayload])).toThrow("another plugin's payload");
  });

  describe('agent plugins ship as subpaths of @jini-ai/agent-plugins', () => {
    const rows = [
      { name: 'posthog', sourceDir: 'packages/agent-plugins/posthog' },
      { name: 'vercel', sourceDir: 'packages/agent-plugins/vercel' },
      { name: 'netlify', sourceDir: 'packages/agent-plugins/netlify' },
    ];
    const exports = {
      '.': './dist/index.js', './lifecycle': './dist/lifecycle/index.js',
      './posthog': './posthog/plugin.json', './posthog/*': './posthog/*',
      './vercel': './vercel/plugin.json', './vercel/*': './vercel/*',
      './netlify': './netlify/plugin.json', './netlify/*': './netlify/*',
    };
    const library = ['dist/index.js', 'dist/lifecycle/install.js', 'core/persistent-state.js', 'persistent-state.js'];
    const subpaths = (paths: readonly string[]) => assertPluginPackageIsolation({
      manifest: { name: '@jini-ai/agent-plugins', exports },
      packedPaths: [...docs, ...[...library, ...paths].map(file => `package/${file}`)], pluginIds,
    }, { agentPluginPackages: rows });
    const subpathExports = (manifestExports: Record<string, unknown>) => assertAgentPluginSubpathExports(
      { manifest: { name: '@jini-ai/agent-plugins', exports: manifestExports } }, { agentPluginPackages: rows });

    it('accepts every row folder next to the library files, including a face named like its provider family', () => {
      expect(() => subpaths(['posthog/plugin.json', 'posthog/skills/posthog/SKILL.md', 'vercel/plugin.json',
        'vercel/targets/vercel.mjs', 'netlify/plugin.json', 'netlify/mcp.json'])).not.toThrow();
    });

    it('checks the split plugin tarball and allows same-named skills but no nested plugins', () => {
      const scratch = mkdtempSync(join(tmpdir(), 'jini-isolation-test-'));
      try {
        const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--json',
          '--cache', join(scratch, 'cache'), '--pack-destination', scratch], {
          cwd: new URL('../../packages/agent-plugins/', import.meta.url), encoding: 'utf8',
        }));
        const archive = join(scratch, filename);
        const manifest = JSON.parse(execFileSync('tar', ['-xzOf', archive, 'package/package.json'], { encoding: 'utf8' }));
        const packedPaths = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n');
        const siblings = ['shadcn-ui', 'supabase', 'ui-ux-design'];
        const split = ['software-engineering', 'ai-engineering', 'database', 'design-taste', 'expo-rn', 'operations', 'react'];
        for (const id of [...siblings, ...split]) {
          expect(packedPaths).toContain(`package/${id}/skills/${id}/SKILL.md`);
          expect(packedPaths).toContain(`package/${id}/plugin.json`);
        }
        expect(packedPaths).toContain('package/expo-rn/skills/expo-onboarding/SKILL.md');
        expect(() => assertPluginPackageIsolation({ manifest, packedPaths, pluginIds })).not.toThrow();
        // Each skill now has one owner. Exercise the original name collisions against
        // the packed manifest without shipping duplicate copies in the core plugin.
        for (const id of siblings) {
          const prefix = `package/software-engineering/skills/${id}/`;
          const skill = `${prefix}SKILL.md`;
          expect(packedPaths).not.toContain(skill);
          const withSkill = [...packedPaths, skill];
          expect(() => assertPluginPackageIsolation({ manifest, packedPaths: withSkill, pluginIds })).not.toThrow();
          for (const file of ['plugin.json', 'plugins/payments-stripe/0.6.17/server/index.mjs']) {
            expect(() => assertPluginPackageIsolation({ manifest, packedPaths: [...withSkill, prefix + file], pluginIds }))
              .toThrow("another plugin's payload");
          }
        }
      } finally { rmSync(scratch, { recursive: true, force: true }); }
    }, 20_000);

    it.each(['vercel/__tests__/vercel.test.mjs', 'vercel/targets/__tests__/fixture.mjs', 'vercel/lib/helper.test.mjs',
      'vercel/node_modules/x/index.js'])('refuses an unpublished file inside a subpath folder: %s', path => {
      expect(() => subpaths(['vercel/plugin.json', path])).toThrow(`unpublished file in ${path}`);
    });

    it.each(['vercel/netlify/plugin.json', 'vercel/plugins/payments-stripe/0.6.17/server/index.mjs', 'posthog/ui-ux-design/SKILL.md'])(
      'refuses a sibling plugin\'s payload nested in a subpath folder: %s', path => {
        expect(() => subpaths([path])).toThrow("another plugin's payload");
      });

    it.each(['dist/content/future-agent/plugin.json', 'extra/plugin.json', 'plugins/payments-stripe/0.6.17/server/index.mjs'])(
      'refuses a plugin payload outside every subpath folder: %s', path => {
        expect(() => subpaths([path])).toThrow(`core package publishes plugin payload ${path}`);
      });

    it('requires both exports of every row', () => {
      expect(() => subpathExports(exports)).not.toThrow();
      const partial: Record<string, unknown> = { ...exports };
      delete partial['./netlify/*'];
      expect(() => subpathExports(partial)).toThrow('export ./netlify/* must be ./netlify/*');
      expect(() => subpathExports({ ...exports, './vercel': './vercel/skills/vercel/SKILL.md' })).toThrow('export ./vercel must be ./vercel/plugin.json');
      expect(() => subpathExports({})).toThrow('export ./posthog must be ./posthog/plugin.json');
    });

    it('refuses an export that reaches into another plugin\'s folder', () => {
      expect(() => subpathExports({ ...exports, './deploy/*': './vercel/*' })).toThrow('export ./deploy/* reaches into vercel/');
      expect(() => subpathExports({ ...exports, './posthog-extra': './netlify/plugin.json' })).toThrow('reaches into netlify/');
    });

    it('a provider package may not carry an agent face', () => {
      expect(() => assertPluginPackageIsolation({ manifest: { name }, packedPaths: [...docs, ownPayload, 'package/posthog/plugin.json'], pluginIds },
        { agentPluginPackages: rows })).toThrow("another plugin's payload in posthog/plugin.json");
    });
  });

  describe('@jini-ai/provider-plugins ships all provider runtimes', () => {
    const distribution = { name: '@jini-ai/provider-plugins' };
    const providerSourceExists = ({ id }: { id: string }) => ['charts-recharts', 'charts-echarts', 'analytics-posthog', 'observability-opentelemetry'].includes(id);
    const agentPluginPackages = [{ name: 'charts-recharts', sourceDir: 'packages/agent-plugins/charts-recharts' }];
    const pack = (paths: string[]) => () => assertPluginPackageIsolation({ manifest: distribution, packedPaths: [...docs, 'package/CHANGELOG.md', ...paths], pluginIds },
      { providerSourceExists, agentPluginPackages });

    it('accepts both chart payloads, their retained licenses and the catalog', () => {
      expect(pack(['package/catalog.json', 'package/plugins/charts-recharts/0.6.19/jini.plugin.json',
        'package/plugins/charts-recharts/0.6.19/client/provider.js', 'package/plugins/charts-recharts/0.6.19/licenses/recharts/LICENSE',
        'package/plugins/charts-echarts/0.6.19/client/provider.js'])).not.toThrow();
    });

    it('accepts a reviewed provider library alongside its payload when its port export targets dist', () => {
      expect(() => assertPluginPackageIsolation({
        manifest: { ...distribution, exports: {
          './observability-opentelemetry/port': { types: './dist/observability-opentelemetry/otel-port.d.ts',
            import: './dist/observability-opentelemetry/otel-port.js' },
        } },
        packedPaths: [...docs, 'package/plugins/observability-opentelemetry/0.6.19/server/index.mjs',
          'package/dist/observability-opentelemetry/contract.js'], pluginIds,
      }, { providerSourceExists, agentPluginPackages })).not.toThrow();
    });

    it('accepts every folder of a reviewed provider\'s explicit dist exports, nested ones included (xai)', () => {
      const xai = { ...distribution, exports: {
        './analytics-posthog/routes': { types: './dist/analytics-posthog/routes.d.ts', import: './dist/analytics-posthog/routes.js' },
        './analytics-posthog/media': { import: './dist/analytics-posthog/media/index.js' },
      } };
      const packXai = (paths: string[]) => () => assertPluginPackageIsolation({ manifest: xai, packedPaths: [...docs, ...paths], pluginIds },
        { providerSourceExists, agentPluginPackages });
      expect(packXai(['package/dist/analytics-posthog/routes.js', 'package/dist/analytics-posthog/preset.d.ts',
        'package/dist/analytics-posthog/media/index.js'])).not.toThrow();
      for (const path of ['dist/analytics-posthog/secret/x.js', 'dist/analytics-posthog/media/deep/x.js']) {
        expect(packXai([`package/${path}`])).toThrow(`unexpected packed file ${path}`);
      }
    });

    it('refuses a reviewed provider library without its port export', () => {
      expect(pack(['package/plugins/observability-opentelemetry/0.6.19/server/index.mjs',
        'package/dist/observability-opentelemetry/contract.js']))
        .toThrow('unexpected packed file dist/observability-opentelemetry/contract.js');
    });

    it('refuses an unreviewed provider library even with a port export', () => {
      expect(() => assertPluginPackageIsolation({
        manifest: { ...distribution, exports: { './future-plugin/port': './dist/future-plugin/x.js' } },
        packedPaths: [...docs, 'package/dist/future-plugin/x.js'], pluginIds,
      }, { providerSourceExists, agentPluginPackages })).toThrow('unexpected packed file dist/future-plugin/x.js');
    });

    // K06: `model-proxy-<vendor>` folders are provider LIBRARY modules (tsc-emitted dist subpaths), never plugins.
    describe('model-proxy library modules', () => {
      const withProxy = ({ id }: { id: string }) => id === 'model-proxy-openai' || providerSourceExists({ id });
      const packWithProxy = (paths: string[]) => () => assertPluginPackageIsolation({ manifest: distribution,
        packedPaths: [...docs, ...paths], pluginIds }, { providerSourceExists: withProxy, agentPluginPackages });

      it('accepts a model-proxy folder as an emitted dist library next to real payloads', () => {
        expect(isProviderLibraryModule({ name: 'model-proxy-openai' })).toBe(true);
        expect(isProviderLibraryModule({ name: 'charts-echarts' })).toBe(false);
        expect(packWithProxy(['package/dist/model-proxy-openai/index.js', 'package/dist/model-proxy-openai/index.d.ts',
          'package/plugins/charts-echarts/0.6.19/client/provider.js'])).not.toThrow();
      });

      it.each(['dist/charts-echarts/client/provider.js', 'dist/analytics-posthog/index.js', 'plugins/model-proxy-openai/0.6.19/index.js',
        'dist/model-proxy-openai/nested/index.js'])('still refuses a mis-packed real plugin or a model-proxy payload: %s', path => {
        expect(packWithProxy([`package/${path}`])).toThrow(`@jini-ai/provider-plugins: unexpected packed file ${path}`);
      });

      it.each(['dist/not-a-module/index.js', 'dist/model-proxy-unknown/index.js', 'lib/model-proxy-openai/index.js'])(
        'still refuses an unknown non-plugin folder: %s', path => {
          expect(packWithProxy([`package/${path}`])).toThrow(`@jini-ai/provider-plugins: unexpected packed file ${path}`);
        });
    });

    it.each(['scripts/build.ts', 'src/charts-recharts/index.ts', 'plugins/unknown-provider/1.0.0/server/index.mjs'])(
      'refuses anything but reviewed provider payloads: %s', path => {
        expect(pack([`package/${path}`])).toThrow(`@jini-ai/provider-plugins: unexpected packed file ${path}`);
      });

    // A bundled npm dependency's license folder is named after that npm package (`licenses/langfuse/`),
    // which can equal an agent plugin name (`@jini-ai/agent-plugins/langfuse`). Its license records are
    // attribution, not a payload; anything else under that folder is still another plugin's payload.
    it.each(['LICENSE', 'NOTICE', 'LICENSE.md', 'LICENSE-SOURCE', 'SOURCE', 'package-license.json'])(
      'accepts a retained license record whose npm package shares an agent plugin name: %s', file => {
        expect(pack([`package/plugins/charts-echarts/0.6.19/licenses/charts-recharts/${file}`])).not.toThrow();
      });

    it.each(['plugins/charts-echarts/0.6.19/licenses/charts-recharts/plugin.json',
      'plugins/charts-echarts/0.6.19/licenses/charts-recharts/skills/SKILL.md'])(
      'still refuses a plugin payload hidden under a license folder: %s', path => {
        expect(pack([`package/${path}`])).toThrow(`@jini-ai/provider-plugins: another plugin's payload in ${path}`);
      });

    it('accepts a provider formerly shipped as a standalone wrapper', () => {
      expect(pack(['package/plugins/analytics-posthog/0.6.19/server/index.mjs'])).not.toThrow();
    });

    it.each(['plugins/charts-echarts/0.6.19/charts-recharts/plugin.json', 'plugins/charts-echarts/0.6.19/ui-ux-design/SKILL.md',
      'plugins/charts-echarts/0.6.19/server/plugins/future-plugin/1.0.0/server/index.mjs'])(
      'refuses another plugin (agent face included) inside a payload: %s', path => {
        expect(pack([`package/${path}`])).toThrow(`@jini-ai/provider-plugins: another plugin's payload in ${path}`);
      });
  });

  it('keeps the catalog metadata-only and forbids even aliased plugin dependencies', () => {
    const catalog = { name: '@jini-ai/plugin-catalog' };
    expect(() => check(catalog, [...docs, 'package/catalog.json'])).not.toThrow();
    expect(() => check(catalog, [...docs, 'package/dist/index.js'])).toThrow('catalog must be metadata-only');
    expect(() => check({ ...catalog, optionalDependencies: { hidden: 'npm:@jini-ai/plugin-payments-stripe@0.6.17' } }, docs))
      .toThrow('forbidden plugin dependency hidden');
  });

  it('normalizes archive prefixes/separators and rejects traversal', () => {
    expect(() => check({ name }, ['./package/plugins/analytics-posthog/0.6.17/server/index.mjs', 'package/'])).not.toThrow();
    expect(() => check({ name }, ['package\\ui-ux-design\\plugin.json'])).toThrow("another plugin's payload");
    expect(() => check({ name }, ['package/plugins/analytics-posthog/../payments-stripe/index.mjs'])).toThrow('Invalid packed path');
  });
});

describe('plugin bundle input isolation', () => {
  const bundle = (inputs: readonly string[]) => assertPluginBundleIsolation({
    pluginId: 'analytics-posthog', packageRoot: '/repo/packages/provider-plugins', inputs,
  });
  it('accepts the selected source, reviewed neutral helpers, and dependencies', () => {
    expect(() => bundle(['src/analytics-posthog/index.ts', 'src/attribution.ts', 'src/telemetry-reporter.ts',
      'src/trim-trailing-slashes.ts', 'node_modules/posthog-node/index.js', '../analytics/src/index.ts'])).not.toThrow();
  });
  it.each(['src/payments-stripe/index.ts', '/repo/packages/provider-plugins/src/payments-stripe/webhook.ts',
    'src/analytics-posthog/../payments-stripe/index.ts', 'src\\payments-stripe\\index.ts', 'src/future-shared.ts',
    'node_modules/@jini-ai/plugin-payments-stripe/plugins/payments-stripe/0.6.17/server/index.mjs',
    '../plugin-payments-stripe/plugins/payments-stripe/0.6.17/server/index.mjs',
    '../agent-plugins/ui-ux-design/plugin.json', '../agent-plugins/slide-design/plugin.json'])(
    'rejects a transitive sibling or unreviewed source: %s', input => {
      expect(() => bundle(['src/analytics-posthog/index.ts', input])).toThrow(`forbidden bundled source ${input}`);
    });
});

describe('distribution packages retain dependency isolation', () => {
  for (const owner of ['@jini-ai/agent-plugins', '@jini-ai/provider-plugins']) {
    it.each(['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies', 'bundledDependencies', 'bundleDependencies'])(
      `${owner} refuses a sibling in %s`, field => {
        const value = field.includes('Dependencies') && field.startsWith('bundle')
          ? ['@jini-ai/plugin-payments-stripe'] : { '@jini-ai/plugin-payments-stripe': '^0.6.17' };
        expect(() => assertPluginPackageIsolation({ manifest: { name: owner, [field]: value }, packedPaths: [], pluginIds }))
          .toThrow('forbidden plugin dependency');
      });
    it(`${owner} refuses a local alias resolving to a sibling`, () => {
      expect(() => assertPluginPackageIsolation({ manifest: { name: owner, dependencies: { innocent: 'file:../innocent' } }, packedPaths: [], pluginIds },
        { resolveLocalDependency: () => '@jini-ai/plugin-payments-stripe' })).toThrow('forbidden local plugin dependency');
    });
  }
});

it.each([
  { import: './vercel/plugin.json' },
  { node: { import: './vercel/plugin.json', default: './dist/index.js' } },
  ['./dist/index.js', './vercel/plugin.json'],
  './dist/../vercel/plugin.json',
  './%76ercel/plugin.json',
  './vercel\\plugin.json',
])('refuses a library export hiding plugin content in conditional or normalized targets: %j', target => {
  const rows = [{ name: 'vercel', sourceDir: 'packages/agent-plugins/vercel' }];
  const exports = { './vercel': './vercel/plugin.json', './vercel/*': './vercel/*', './library': target };
  expect(() => assertAgentPluginSubpathExports({ manifest: { name: '@jini-ai/agent-plugins', exports } }, { agentPluginPackages: rows }))
    .toThrow('export ./library reaches into vercel/');
});
