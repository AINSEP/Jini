import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { packlist } from '@pnpm/fs.packlist';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { checkPublishedRuntimeImports } from '../check-published-runtime-imports.js';

let repoRoot: string;
function write(path: string, content: string): void {
  const file = join(repoRoot, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function manifest(pkg: string, fields: object = {}): void {
  write(`packages/${pkg}/package.json`, JSON.stringify({ name: `@jini-ai/${pkg}`, version: '1.0.0', files: ['dist'], ...fields }));
}

beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), 'jini-runtime-imports-'));
  write('pnpm-workspace.yaml', 'packages:\n  - packages/*\n');
});
afterEach(() => rmSync(repoRoot, { recursive: true, force: true }));

it('requires classification of the loader resolved by the default source supervisor', async () => {
  const peerDependencies = { tsx: '^4.19.0' };
  const peerDependenciesMeta = { tsx: { optional: true } };
  manifest('platform', { devDependencies: peerDependencies });
  write('packages/platform/dist/process/launch.js', `
    import { createRequire } from "node:module";
    export const loader = () => createRequire(import.meta.url).resolve("tsx");
  `);
  const expected = { file: 'packages/platform/dist/process/launch.js:3', reason: expect.stringContaining('"tsx"') };
  expect(await checkPublishedRuntimeImports({ repoRoot })).toMatchObject([expected]);
  manifest('platform', { peerDependencies, peerDependenciesMeta });
  expect(await checkPublishedRuntimeImports({ repoRoot })).toMatchObject([expected]);
  manifest('platform', { peerDependencies, peerDependenciesMeta, jini: {
    optionalPeers: { tsx: 'opt-in: source supervisor — Install tsx to run the supervisor from TypeScript.' },
  }});
  expect(await checkPublishedRuntimeImports({ repoRoot })).toEqual([]);
});

it('checks the emitted SDK imports even when the public exporter points at a self-contained bundle', async () => {
  const pkg = 'provider-plugins';
  const sdk = ['api', 'otlp-transformer', 'resources', 'sdk-metrics', 'semantic-conventions'];
  const exports = { './observability-opentelemetry/exporter': {
    types: './dist/observability-opentelemetry/exporter.d.ts',
    default: './plugins/otel/index.mjs',
  }};
  const settings = { exports, devDependencies: Object.fromEntries(sdk.map(name => [`@opentelemetry/${name}`, '*'])) };
  const path = 'dist/observability-opentelemetry/exporter';
  manifest(pkg, { ...settings, files: ['dist', 'plugins'] });
  write(`packages/${pkg}/${path}.js`, sdk.map(name => `import "@opentelemetry/${name}";`).join('\n'));
  write(`packages/${pkg}/${path}.d.ts`, 'export declare const exporter: () => void;');
  write(`packages/${pkg}/plugins/otel/index.mjs`, 'export const exporter = () => {};');
  expect((await checkPublishedRuntimeImports({ repoRoot })).map(({ reason }) => reason))
    .toEqual(sdk.map(name => expect.stringContaining(`"@opentelemetry/${name}"`)));

  manifest(pkg, { ...settings, files: ['dist', 'plugins', `!${path}.js`] });
  write(`packages/${pkg}/dist/observability-opentelemetry/otel-port.js`, 'export const port = {};');
  expect(await checkPublishedRuntimeImports({ repoRoot })).toEqual([]);
  const files = await packlist(join(repoRoot, 'packages', pkg));
  expect(files).toContain(`${path}.d.ts`);
  expect(files).toContain('plugins/otel/index.mjs');
  expect(files).not.toContain(`${path}.js`);
});

it('checks source exports, dynamic imports and CommonJS loads and ignores erased types', async () => {
  manifest('example');
  write('packages/example/dist/index.ts', `
    import type { T } from "erased";
    export { value } from "reexport/subpath";
    export const load = () => import(\`@scope/dynamic/lazy\`);
    export const common = require("common");
    export const resolve = require.resolve("resolution");
  `);
  expect((await checkPublishedRuntimeImports({ repoRoot })).map(({ reason }) => reason)).toEqual([
    expect.stringContaining('"reexport/subpath"'), expect.stringContaining('"@scope/dynamic/lazy"'),
    expect.stringContaining('"common"'), expect.stringContaining('"resolution"'),
  ]);
});

it('uses a packed tool project’s own manifest and keeps skill examples as documentation', async () => {
  manifest('skills', { files: ['skills'] });
  write('packages/skills/skills/example/examples/widget.tsx', 'import { Button } from "@/ui";');
  write('packages/skills/skills/example/scripts/run.mjs', 'import "tool-library";');
  write('packages/skills/skills/example/scripts/package.json', JSON.stringify({
    name: 'standalone-tool', private: true, dependencies: { 'tool-library': '^1.0.0' },
  }));
  expect(await checkPublishedRuntimeImports({ repoRoot })).toEqual([]);

  write('packages/skills/skills/example/scripts/package.json', JSON.stringify({
    name: 'standalone-tool', private: true, devDependencies: { 'tool-library': '^1.0.0' },
  }));
  expect(await checkPublishedRuntimeImports({ repoRoot })).toMatchObject([{
    file: 'packages/skills/skills/example/scripts/run.mjs:1', reason: expect.stringContaining('standalone-tool'),
  }]);
});
