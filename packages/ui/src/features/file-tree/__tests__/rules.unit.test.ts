import { expect, it } from 'vitest';
import { ancestorFolderPaths, buildFileTree, fileIconKind, fileTreeKeyAction, visibleFileRows } from '../rules.js';

it('ignores empty segments and repeated paths but preserves the original file identity', () => {
  const nodes = buildFileTree({ paths: ['', '///', '/x//docs/a.md', 'x/docs/a.md', 'x/docs/README'] });
  expect(ancestorFolderPaths({ filePath: '/x//docs/a.md' })).toEqual(['x', 'x/docs']);
  expect(visibleFileRows({ nodes, isExpanded: () => true }).map(row => [row.node.path, row.parentPath])).toEqual([
    ['x', null], ['x/docs', 'x'], ['/x//docs/a.md', 'x/docs'], ['x/docs/README', 'x/docs'],
  ]);
});

it('orders files before folders, sorts numbers and breaks collator ties deterministically', () => {
  const paths = ['b/a', 'a/a', 'file10', 'a.md', 'file2', 'A.md'];
  const names = (input: string[]) => buildFileTree({ paths: input }).map(node => node.name);
  const expected = ['A.md', 'a.md', 'file2', 'file10', 'a', 'b'];
  expect(names(paths)).toEqual(expected);
  expect(names(paths.slice().reverse())).toEqual(expected);
});

it('leaves empty views and prototype-named keys alone and clamps keyboard moves at the edges', () => {
  const nodes = buildFileTree({ paths: ['a', 'b'] });
  const isExpanded = () => false;
  const rows = visibleFileRows({ nodes, isExpanded });
  const press = (key: string, currentKey = 'file:a') => fileTreeKeyAction({ rows, currentKey, key, isExpanded });
  expect(fileTreeKeyAction({ rows: [], currentKey: 'file:a', key: 'Home', isExpanded })).toEqual({});
  expect(press('constructor')).toEqual({});
  expect(press('ArrowLeft')).toEqual({ focus: 'file:a' });
  expect(press('ArrowRight')).toEqual({ focus: 'file:a' });
  expect(press('ArrowDown', 'file:b')).toEqual({ focus: 'file:b' });
  expect(press('ArrowUp', 'file:missing')).toEqual({ focus: 'file:a' });
});

it('retains focus when an expanded folder has no visible child', () => {
  const nodes = [{ name: 'a', path: 'a', kind: 'folder' as const, children: [] }];
  const isExpanded = () => true;
  const rows = visibleFileRows({ nodes, isExpanded });
  expect(fileTreeKeyAction({ rows, currentKey: 'folder:a', key: 'ArrowRight', isExpanded })).toEqual({ focus: 'folder:a' });
});

it('assigns file icons for extension families, hidden files, plain names and unrecognized extensions', () => {
  expect(['a.json', 'docs.mdx', 'a.jsx', 'a.mts', '.env', 'index.html', 'a.scss', 'a.PNG', 'a.sh', 'a.txt', 'NOTICE', 'a.zip', 'a.constructor']
    .map(fileName => fileIconKind({ fileName }))).toEqual([
    'json', 'markdown', 'javascript', 'typescript', 'config', 'html', 'css', 'image', 'shell', 'text', 'file', 'file', 'file',
  ]);
});
