import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkAgentPluginContent, moduleSpecifiers, refusedSpecifier } from '../check-agent-plugin-content.js';

let root: string;
function write(required: { file: string; content: string }): void {
  const path = join(root, required.file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, required.content);
}
const plugin = (name: string) => write({ file: `packages/agent-plugins/${name}/plugin.json`, content: `{"name":"${name}"}` });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jini-agent-plugin-content-'));
  plugin('fixture-host');
  plugin('fixture-other');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('agent plugin content imports', () => {
  it('accepts node built-ins, @jini-ai contracts and relative files inside the same plugin', () => {
    write({ file: 'packages/agent-plugins/fixture-host/lib/deploy.mjs', content: [
      "import { readFile } from 'node:fs/promises';",
      "import { sanitize } from '@jini-ai/core/plugin-directory';",
      "import { helper } from './helper.mjs';",
      "export { other } from '../skills/fixture-host/scripts/other.mjs';",
      "/** @type {import('./types.mjs').Options} */",
      "const options = await import('./optional.mjs');",
    ].join('\n') });
    expect(checkAgentPluginContent({ repoRoot: root })).toEqual([]);
  });

  it.each([
    ["import x from '../../fixture-other/lib/x.mjs';", 'imports a path outside its own plugin folder: ../../fixture-other/lib/x.mjs'],
    ["import x from '../../../../apps/website/src/server/x.mjs';", 'imports a path outside its own plugin folder: ../../../../apps/website/src/server/x.mjs'],
    ["import x from '@jini-ai/plugin-fly/plugin.json';", 'imports another plugin: @jini-ai/plugin-fly/plugin.json'],
    ["import x from '@jini-ai/provider-plugins';", 'imports another plugin: @jini-ai/provider-plugins'],
    ["import yaml from 'yaml';", 'imports a module that is neither node:*, @jini-ai/* nor relative: yaml'],
    ["import x from '/Users/someone/host-app/x.mjs';", 'imports a module that is neither node:*, @jini-ai/* nor relative: /Users/someone/host-app/x.mjs'],
    ["export * from '../../fixture-other/x.mjs';", 'imports a path outside its own plugin folder: ../../fixture-other/x.mjs'],
    ["const x = await import('../../fixture-other/x.mjs');", 'imports a path outside its own plugin folder: ../../fixture-other/x.mjs'],
    ["const x = require('fs');", 'imports a module that is neither node:*, @jini-ai/* nor relative: fs'],
    ["/** @param {import('../../fixture-other/types.mjs').T} value */\nexport const f = value => value;", 'imports a path outside its own plugin folder: ../../fixture-other/types.mjs'],
    ["export const f = 1;\n// @typedef {import('@jini-ai/plugin-render').X} X", 'imports another plugin: @jini-ai/plugin-render'],
    ["import x from '@jini-ai/agent-plugins/fixture-other/lib/x.mjs';", 'imports another plugin: @jini-ai/agent-plugins/fixture-other/lib/x.mjs'],
    ["const manifest = await import('@jini-ai/agent-plugins/fixture-other');", 'imports another plugin: @jini-ai/agent-plugins/fixture-other'],
  ])('refuses %s', (content, reason) => {
    write({ file: 'packages/agent-plugins/fixture-host/lib/deploy.mjs', content });
    expect(checkAgentPluginContent({ repoRoot: root })).toEqual([
      { rule: 'P2-agent-plugin-content', file: 'packages/agent-plugins/fixture-host/lib/deploy.mjs', reason },
    ]);
  });

  it('a sibling subpath is refused even when the sibling is not in the reviewed table; its own subpath and library entries are not', () => {
    write({ file: 'packages/agent-plugins/fixture-host/lib/deploy.mjs', content: [
      "import { parse } from '@jini-ai/agent-plugins/admin-surfaces';",
      "import own from '@jini-ai/agent-plugins/fixture-host/lib/helper.mjs';",
    ].join('\n') });
    expect(checkAgentPluginContent({ repoRoot: root })).toEqual([]);
    expect(refusedSpecifier({ specifier: '@jini-ai/agent-plugins/vercel/targets/vercel.mjs', file: '/r/packages/agent-plugins/netlify/a.mjs',
      pluginRoot: '/r/packages/agent-plugins/netlify' })).toBe('imports another plugin');
  });

  it('skips unpublished __tests__ folders at any depth', () => {
    write({ file: 'packages/agent-plugins/fixture-host/__tests__/frame.test.mjs', content: "import { JSDOM } from 'jsdom';" });
    write({ file: 'packages/agent-plugins/fixture-host/lib/__tests__/prop.test.mjs', content: "import fc from 'fast-check';" });
    expect(checkAgentPluginContent({ repoRoot: root })).toEqual([]);
  });

  it('scans nested skill helpers but not dependency trees, and ignores folders without a plugin.json', () => {
    write({ file: 'packages/agent-plugins/fixture-host/skills/a/scripts/run.mjs', content: "import 'left-pad';" });
    write({ file: 'packages/agent-plugins/fixture-host/node_modules/dep/index.mjs', content: "import 'left-pad';" });
    write({ file: 'packages/agent-plugins/src/lifecycle/x.mjs', content: "import 'left-pad';" });
    expect(checkAgentPluginContent({ repoRoot: root }).map(violation => violation.file))
      .toEqual(['packages/agent-plugins/fixture-host/skills/a/scripts/run.mjs']);
  });

  it('a listed self-installed script folder may import only what its own package.json declares', () => {
    const scripts = 'packages/agent-plugins/fixture-host/skills/a/scripts';
    write({ file: `${scripts}/package.json`, content: '{"dependencies":{"sharp":"^0.35.6","@jini-ai/plugin-fly":"1.0.0"}}' });
    write({ file: `${scripts}/run.mjs`, content: "import sharp from 'sharp';\nimport x from 'left-pad';\nimport fly from '@jini-ai/plugin-fly';" });
    write({ file: `${scripts}/nested/inner.mjs`, content: "import sharp from 'sharp';" });
    write({ file: 'packages/agent-plugins/fixture-other/scripts/package.json', content: '{"dependencies":{"sharp":"^0.35.6"}}' });
    write({ file: 'packages/agent-plugins/fixture-other/scripts/run.mjs', content: "import sharp from 'sharp';" });
    expect(checkAgentPluginContent({ repoRoot: root }, { selfInstalledScriptDirs: [scripts] })).toEqual([
      { rule: 'P2-agent-plugin-content', file: `${scripts}/nested/inner.mjs`, reason: 'imports a module that is neither node:*, @jini-ai/* nor relative: sharp' },
      { rule: 'P2-agent-plugin-content', file: `${scripts}/run.mjs`, reason: 'imports a module that is neither node:*, @jini-ai/* nor relative: left-pad' },
      { rule: 'P2-agent-plugin-content', file: `${scripts}/run.mjs`, reason: 'imports another plugin: @jini-ai/plugin-fly' },
      { rule: 'P2-agent-plugin-content', file: 'packages/agent-plugins/fixture-other/scripts/run.mjs', reason: 'imports a module that is neither node:*, @jini-ai/* nor relative: sharp' },
    ]);
  });

  it('a listed folder without a package.json allows no bare import', () => {
    const scripts = 'packages/agent-plugins/fixture-host/skills/a/scripts';
    write({ file: `${scripts}/run.mjs`, content: "import sharp from 'sharp';" });
    expect(checkAgentPluginContent({ repoRoot: root }, { selfInstalledScriptDirs: [scripts] }).map(violation => violation.reason))
      .toEqual(['imports a module that is neither node:*, @jini-ai/* nor relative: sharp']);
  });

  it('lets only the reviewed generated bundle leave exactly React to its host', () => {
    const supplied = ['react', 'react/jsx-runtime', 'react-dom/client'].map(name => `import '${name}';`).join('\n');
    const bundle = 'packages/agent-plugins/office/pdf/ui/pdf.bundle.mjs';
    const other = 'packages/agent-plugins/office/pdf/ui/other.bundle.mjs';
    plugin('office');
    write({ file: bundle, content: `${supplied}\nimport 'react-dom';\nimport 'left-pad';` });
    write({ file: other, content: supplied });
    const refused = (file: string, specifier: string) => ({ rule: 'P2-agent-plugin-content', file,
      reason: `imports a module that is neither node:*, @jini-ai/* nor relative: ${specifier}` });
    expect(checkAgentPluginContent({ repoRoot: root })).toEqual([
      refused(other, 'react'), refused(other, 'react/jsx-runtime'), refused(other, 'react-dom/client'),
      refused(bundle, 'react-dom'), refused(bundle, 'left-pad'),
    ]);
  });

  it('does not read import-like text in strings as a module reference', () => {
    expect(moduleSpecifiers({ file: 'x.mjs', source: "const text = \"import('left-pad')\";\nexport default text;" })).toEqual([]);
  });

  it('the checked-in agent plugin content passes', () => {
    expect(checkAgentPluginContent({ repoRoot: fileURLToPath(new URL('../../', import.meta.url)) })).toEqual([]);
  });
});

it('accepts a plugin’s own relative imports with relative or trailing-slash roots', () => {
  for (const pluginRoot of ['packages/agent-plugins/fly', 'packages/agent-plugins/fly/', './packages/agent-plugins/fly/']) {
    expect(refusedSpecifier({ pluginRoot, file: `${pluginRoot}/scripts/deploy.mjs`, specifier: './helper.mjs' })).toBeUndefined();
    expect(refusedSpecifier({ pluginRoot, file: `${pluginRoot}/scripts/deploy.mjs`, specifier: '../../other/helper.mjs' })).toBe('imports a path outside its own plugin folder');
  }
  write({ file: 'packages/agent-plugins/fixture-host/lib/deploy.mjs', content: "import './helper.mjs';" });
  expect(checkAgentPluginContent({ repoRoot: root + '/' })).toEqual([]);
});
