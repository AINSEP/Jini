import { expect, it } from 'vitest';
import { readAgentPluginAsset, readAgentPluginHtmlFragment } from '../html-fragment.js';
import { scopePluginCss } from '../core/plugin-ui/scope-css.js';

const scoped = (css: string, source: string) => scopePluginCss({ css, pluginId: 'test' }, { source });

function fixture(files: Record<string, string>, pluginId = 'test') {
  const plugin = {
    pluginId, packageRoot: '/test',
    async readPageText({ filename }: { filename: string }) {
      const value = files[filename];
      if (value === undefined) throw new Error('Missing file');
      return value;
    },
  };
  const admit = (entryPath: string) => readAgentPluginHtmlFragment({ plugin, entryPath });
  const asset = async (assetPath: string) => {
    const { body } = await readAgentPluginAsset({ plugin, assetPath });
    return new TextDecoder().decode(body);
  };
  return { admit, asset };
}

it('maps all relative ESM specifiers without changing unrelated strings, comments or packages', async () => {
  const source = [
    "import { a } from './a.mjs';", 'import "./side.mjs";',
    "export * from '../common.mjs';", "export { b } from './b.mjs';",
    "const lazy = import( './lazy.mjs?x=1' );",
  ];
  const unchanged = ["import 'pkg/base.mjs';", "const text = \"import './text.mjs'\";", "// from './comment.mjs'"];
  for (const file of ['main.mjs', 'main.js']) {
    const { admit, asset } = fixture({
      'page.html': `<div data-assets="${file}"></div>`,
      [file]: [...source, ...unchanged].join('\n'),
    });
    await admit('page.html');
    expect(await asset('main.js')).toBe([...source.map(line => line.replace('.mjs', '.js')), ...unchanged].join('\n'));
  }
});

it('keeps independent admissions and revokes only the entry being reread', async () => {
  const files = {
    'a.html': '<div data-assets="a.mjs"></div>', 'b.html': '<div data-assets="b.css"></div>',
    'a.mjs': 'A', 'b.css': '.b { color: red }', 'other.mjs': 'Other',
  };
  const { admit, asset } = fixture(files);
  await admit('a.html');
  await admit('b.html');
  expect(await asset('a.js')).toBe('A');
  expect(await asset('b.css')).toBe(scoped(files['b.css'], 'b.css'));
  await expect(asset('other.js')).rejects.toThrow('Plugin page refused');
  await expect(fixture(files).asset('a.js')).rejects.toThrow('Plugin page refused');
  files['a.html'] = '<script></script>';
  await expect(admit('a.html')).rejects.toThrow('Plugin page refused');
  await expect(asset('a.js')).rejects.toThrow('Plugin page refused');
  expect(await asset('b.css')).toBe(scoped(files['b.css'], 'b.css'));
});

it('refuses conflicting public URLs across active entries', async () => {
  const { admit, asset } = fixture({
    'a.html': '<div data-assets="a.mjs"></div>', 'b.html': '<div data-assets="a.js"></div>',
    'a.mjs': 'Approved', 'a.js': 'Collision',
  });
  await admit('a.html');
  await expect(admit('b.html')).rejects.toThrow('Plugin page refused');
  expect(await asset('a.js')).toBe('Approved');
});

it('requires a fresh verdict to read the fragment before serving its declared asset', async () => {
  const files = { 'page.html': '<div data-assets="page.css"></div>', 'page.css': 'div { color: blue }' };
  const original = fixture(files);
  await original.admit('page.html');
  expect(await original.asset('page.css')).toBe(scoped(files['page.css'], 'page.css'));

  const fresh = fixture(files);
  await expect(fresh.asset('page.css')).rejects.toThrow('Plugin page refused');
  await fresh.admit('page.html');
  expect(await fresh.asset('page.css')).toBe(scoped(files['page.css'], 'page.css'));
});

it('wraps the admitted fragment in a mount root named for the plugin', async () => {
  const { admit } = fixture({ 'page.html': '<section class="cal" data-assets="page.css"></section>' }, 'jini.calendar');
  expect(await admit('page.html')).toEqual({
    html: '<div data-jini-plugin="jini.calendar"><section class="cal" data-assets="page.css"></section></div>',
    assets: ['page.css'],
  });
});

it('refuses fragments that set the loader-owned root or look attributes', async () => {
  for (const name of ['data-jini-plugin', 'data-jini-look']) {
    const { admit } = fixture({ 'page.html': `<div ${name}="other"></div>` });
    await expect(admit('page.html')).rejects.toThrow(`Plugin page refused: ${name} is set by the plugin UI loader, not by the fragment`);
  }
});

it('refuses a plugin id that cannot be written into the root attribute', async () => {
  const { admit } = fixture({ 'page.html': '<div></div>' }, 'x"><script>');
  await expect(admit('page.html')).rejects.toThrow('cannot name a plugin UI root');
});

it('serves stylesheets layered and scoped, and names the stylesheet when one is refused', async () => {
  const { admit, asset } = fixture({
    'page.html': '<div data-assets="ok.css bad.css"></div>',
    'ok.css': ':root { --tone: red } .a { color: var(--tone) }',
    'bad.css': "@import 'x.css'; .a { color: red }",
  });
  await admit('page.html');
  const css = await asset('ok.css');
  expect(css).toContain('@layer jini-plugin {');
  expect(css).toContain('@scope ([data-jini-plugin="test"]:not([data-jini-look="custom"])) to ([data-jini-plugin])');
  expect(css).toContain(':scope { --tone: red }');
  await expect(asset('bad.css')).rejects.toThrow('Plugin stylesheet bad.css refused: @import cannot be scoped to the plugin root');
});

it('serves fallback CSS only for an admitted asset and an explicit prefix request', async () => {
  const plugin = {
    pluginId: 'test', packageRoot: '/test',
    async readPageText({ filename }: { filename: string }) {
      return filename === 'index.html' ? '<section data-assets="style.css"></section>' : 'button, input { color: red }';
    },
  };
  const request = { plugin, assetPath: 'style.css' };
  await expect(readAgentPluginAsset(request, { selectorPrefix: true })).rejects.toThrow('Plugin page refused');
  await readAgentPluginHtmlFragment({ plugin, entryPath: 'index.html' });
  const { body } = await readAgentPluginAsset(request, { selectorPrefix: true });
  const prefix = '[data-jini-plugin="test"]:not([data-jini-look="custom"])';
  expect(new TextDecoder().decode(body)).toContain(`${prefix} button, ${prefix} input { color: red }`);
  expect(new TextDecoder().decode((await readAgentPluginAsset(request)).body)).toContain('@scope (');
});
