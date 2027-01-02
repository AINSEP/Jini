import { expect, it } from 'vitest';
import { assertDocumentedExportRemovals } from '../lib/release-export-removals.js';

const name = '@jini-ai/ui';
const published = {
  '.': './index.js', './sketch-editor': './sketch-editor.js', './html-editor': './html-editor.js',
};
const candidate = { '.': './index.js', './html-editor': null };

function note({ owner = name, body }: { owner?: string; body: string }): string {
  return `---\n"${owner}": patch\n---\n\n${body}\n`;
}

it('names every export missing from the published map, including entries blocked by null', () => {
  expect(() => assertDocumentedExportRemovals({ name, published, candidate, changesets: [] }))
    .toThrow(/@jini-ai\/ui\/html-editor[\s\S]+@jini-ai\/ui\/sketch-editor/);
});

it('requires exact references in a changeset owned by the package', () => {
  const elsewhere = note({ owner: '@jini-ai/canvas', body: 'Moved `@jini-ai/ui/sketch-editor`.' });
  const prefix = note({ body: 'Moved `./sketch-editor/engine`.' });
  expect(() => assertDocumentedExportRemovals({ name, published, candidate, changesets: [elsewhere, prefix] }))
    .toThrow('@jini-ai/ui/sketch-editor');
  const documented = note({ body: 'Moved `@jini-ai/ui/sketch-editor` and `./html-editor`.' });
  expect(() => assertDocumentedExportRemovals({ name, published, candidate, changesets: [documented] })).not.toThrow();
});

it('allows root export syntax changes and new subpaths without a changeset', () => {
  expect(() => assertDocumentedExportRemovals({
    name, published: { import: './index.js' }, candidate: { '.': './next.js', './new': './new.js' }, changesets: [],
  })).not.toThrow();
});

it('accepts a removal noted in the changelog section of the release, and no other section', () => {
  const body = '- Moved `@jini-ai/ui/sketch-editor` and `./html-editor`.';
  const check = (changelog: string) => assertDocumentedExportRemovals({
    name, published, candidate, changesets: [], release: { changelog, version: '0.2.0' },
  });
  expect(() => check(`## 0.2.0\n\n${body}\n\n## 0.1.0\n\n- Older.\n`)).not.toThrow();
  expect(() => check(`## 0.2.0\n\n- Newer.\n\n## 0.1.0\n\n${body}\n`)).toThrow('@jini-ai/ui/sketch-editor');
  expect(() => check(`## 0.1.0\n\n${body}\n`)).toThrow('@jini-ai/ui/sketch-editor');
});
