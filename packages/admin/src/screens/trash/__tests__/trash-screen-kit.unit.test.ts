import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateAdminScreenKit } from '../../../react/screen-kit-requirements.js';

const collaborators = [
  '../Trash.tsx',
  '../hooks/use-trash.hooks.ts',
  '../../../react/components/ConfirmDialog/ConfirmDialog.tsx',
  '../../../react/components/ConfirmDialog/ConfirmDialog.hooks.tsx',
];

function importedBindings(relativePath: string): string[] {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  return [...source.matchAll(/^import \{ ([^\n]+) \} from ['"][^'"]+\/kit\.js['"];/gm)]
    .flatMap(([, names]) => names!.split(', ').filter(name => !name.startsWith('type ')));
}

describe('Trash screen kit', () => {
  it('lists every binding used by the screen and its built-in collaborators', () => {
    const issues = validateAdminScreenKit('Trash', {});
    expect(issues.every(issue => issue.problem === 'missing')).toBe(true);
    expect(issues.map(issue => issue.path.split('.').at(-1)).sort())
      .toEqual([...new Set(collaborators.flatMap(importedBindings))].sort());
  });
});
