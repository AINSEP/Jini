import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { screenKitRequirements } from '../../core/screen-kit-manifest.js';
import { validateAdminScreenKit, type AdminScreenKit } from '../../core/screen-kit-requirements.js';

const sourceRoot = dirname(fileURLToPath(import.meta.url));
const confirmDialog = [
  '../components/ConfirmDialog/ConfirmDialog.tsx',
  '../components/ConfirmDialog/ConfirmDialog.hooks.tsx',
];
const screens = {
  Dashboard: { directory: 'dashboard', shared: [] },
  Database: { directory: 'database', shared: [] },
  'Import/Export': { directory: 'import-export', shared: [] },
  Library: { directory: 'library', shared: [] },
  Sites: { directory: 'sites', shared: confirmDialog },
  Skills: { directory: 'skills', shared: ['../../screens/plugins/agent-plugins-visuals.tsx'] },
  Trash: { directory: 'trash', shared: confirmDialog },
  Workspace: { directory: 'workspace', shared: [] },
} satisfies Record<keyof typeof screenKitRequirements, { directory: string; shared: readonly string[] }>;

function sourceFiles(directory: string): string[] {
  const root = resolve(sourceRoot, '../../screens', directory);
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .map(name => name.replaceAll('\\', '/'))
    .filter(name => /\.tsx?$/.test(name) && !/(^|\/)__tests__\/|\.(test|spec)\./.test(name))
    .map(name => `../../screens/${directory}/${name}`);
}

function importedBindings(relativePath: string): string[] {
  const source = readFileSync(resolve(sourceRoot, relativePath), 'utf8');
  return [...source.matchAll(/^import\s*\{([^{}]+)\}\s*from\s*['"][^'"]+\/kit\.js['"]/gm)]
    .flatMap(([, names]) => names!.split(',').map(name => name.trim()))
    .filter(name => name && !name.startsWith('type '))
    .map(name => name.split(/\s+as\s+/)[0]!);
}

describe('screen kit requirements', () => {
  for (const screen of Object.keys(screens) as (keyof typeof screens)[]) {
    it(`lists each kit binding used by ${screen} and its built-in collaborators`, () => {
      const { directory, shared } = screens[screen];
      const used = [...new Set([...sourceFiles(directory), ...shared].flatMap(importedBindings))].sort();
      const issues = validateAdminScreenKit(screen, {});
      expect(issues.every(issue => issue.problem === 'missing')).toBe(true);
      expect(issues.map(issue => issue.path.split('.').at(-1)).sort()).toEqual(used);
    }, 60_000);
  }

  it('rejects an identifier that has no screen declaration', () => {
    const unknownScreen = 'Unknown' as Parameters<typeof validateAdminScreenKit>[0];
    expect(() => validateAdminScreenKit(unknownScreen, {})).toThrow('Unknown admin screen: Unknown');
  });

  it('accepts a complete screen kit and reports all malformed or missing bindings', () => {
    const kit = {
      components: { Icon: () => null },
      query: {
        useFetchQuery: () => { throw new Error('Validation must never invoke hooks'); },
        useInvalidate: () => () => undefined,
      },
    } satisfies AdminScreenKit<'Dashboard'>;
    expect(validateAdminScreenKit('Dashboard', kit)).toEqual([]);
    expect(validateAdminScreenKit('Dashboard', { components: { Icon: 'x' }, query: {} })).toEqual([
      { path: 'components.Icon', problem: 'invalid', expected: 'component' },
      { path: 'query.useFetchQuery', problem: 'missing', expected: 'function' },
      { path: 'query.useInvalidate', problem: 'missing', expected: 'function' },
    ]);
  });
});
