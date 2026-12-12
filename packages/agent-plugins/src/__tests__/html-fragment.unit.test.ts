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
