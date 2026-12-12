import { expect, it } from 'vitest';
import { readAgentPluginAsset, readAgentPluginHtmlFragment } from '../html-fragment.js';

function fixture(files: Record<string, string>) {
  const plugin = {
    pluginId: 'test', packageRoot: '/test',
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
    'a.mjs': 'A', 'b.css': 'B', 'other.mjs': 'Other',
  };
  const { admit, asset } = fixture(files);
  await admit('a.html');
  await admit('b.html');
  expect(await asset('a.js')).toBe('A');
  expect(await asset('b.css')).toBe('B');
  await expect(asset('other.js')).rejects.toThrow('Plugin page refused');
  await expect(fixture(files).asset('a.js')).rejects.toThrow('Plugin page refused');
  files['a.html'] = '<script></script>';
  await expect(admit('a.html')).rejects.toThrow('Plugin page refused');
  await expect(asset('a.js')).rejects.toThrow('Plugin page refused');
  expect(await asset('b.css')).toBe('B');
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
  expect(await original.asset('page.css')).toBe(files['page.css']);

  const fresh = fixture(files);
  await expect(fresh.asset('page.css')).rejects.toThrow('Plugin page refused');
  await fresh.admit('page.html');
  expect(await fresh.asset('page.css')).toBe(files['page.css']);
});
