import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  argumentTexts, TABLE_FILE, unaccounted, withFirstVersions, type Draft, type Row,
} from '../generate-capability-table.js';
import { sourceCommands } from '../lib/capability-commands.js';
import { checkScreenDeclarations } from '../lib/capability-screens.js';
import { REPO_ROOT } from '../lib/walk-imports.js';

const roots: string[] = [];
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'capability-table-'));
  roots.push(root);
  mkdirSync(join(root, 'packages'), { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const draft = (type: Draft['type'], name: string): Draft =>
  ({ type, name, summary: 's', description: 'd', toolCall: '', package: 'p' });

describe('first versions', () => {
  const previous: Row[] = [
    { ...draft('command', 'old'), firstVersion: '1.0.0 or earlier' },
    { ...draft('command', 'pending'), firstVersion: 'unreleased' },
  ];
  const drafts = [draft('command', 'pending'), draft('command', 'old'), draft('command', 'new'), draft('package', 'old')];
  const versions = (rows: Row[]): string[] => rows.map(row => `${row.type} ${row.name} ${row.firstVersion}`);

  it('keeps a known row, matched on type and name, and marks a new one unreleased', () => {
    expect(versions(withFirstVersions(drafts, previous))).toEqual([
      'command new unreleased', 'command old 1.0.0 or earlier', 'command pending unreleased', 'package old unreleased',
    ]);
  });

  it('stamps only unreleased rows with the release', () => {
    expect(versions(withFirstVersions(drafts, previous, { release: '2.0.0' }))).toEqual([
      'command new 2.0.0', 'command old 1.0.0 or earlier', 'command pending 2.0.0', 'package old 2.0.0',
    ]);
  });

  it('refuses two rows with one type and name', () => {
    expect(() => withFirstVersions([draft('feature', 'a'), draft('feature', 'a')], [])).toThrow('Two feature rows');
  });
});

describe('screen declarations', () => {
  it('reports every screen without a usable one', () => {
    const root = tree({
      'packages/admin/src/screens/one/One.tsx': '',
      'packages/admin/src/screens/two/screen.json': '{"name":"Two","summary":""}',
      'packages/admin/src/screens/three/screen.json': '{"name":"Three","summary":"Third."}',
      'packages/agent-plugins/four/ui/four.html': '',
    });
    expect(checkScreenDeclarations(root).map(violation => violation.file)).toEqual([
      'packages/admin/src/screens/one/screen.json',
      'packages/admin/src/screens/two/screen.json',
      'packages/agent-plugins/four/ui/screen.json',
    ]);
  });

  it('passes in this repository', () => {
    expect(checkScreenDeclarations(REPO_ROOT)).toEqual([]);
  });
});

describe('source declarations', () => {
  it('publishes the host-named key tool and still reports a second unknown declaration', () => {
    const file = 'packages/agent-plugins/src/connect/api-keys.ts';
    const scan = sourceCommands(tree({ [file]: `
      export function createApiKeyTools(toolId: string) {
        return [{ name: toolId, description: 'Manage keys.', inputSchema: {} },
          { name: toolId, description: 'Another tool.', inputSchema: {} }];
      }
    ` }));
    expect(scan.hosted?.get('@jini-ai/agent-plugins/connect')).toEqual(['createApiKeyTools (host-defined id): Manage keys.']);
    expect(unaccounted(scan.unread)).toHaveLength(1);
  });

  it('reads ids built from constants, spec tables and helpers, and reports a host-chosen one', () => {
    const root = tree({
      'packages/demo/package.json': '{"name":"@jini-ai/demo","exports":{}}',
      'packages/demo/src/ids.ts': 'export const PREFIX = "demo_";',
      'packages/demo/src/tools.ts': `
        import { PREFIX } from './ids.js';
        const specs = [{ verb: 'attach' }, { verb: 'detach' }];
        export const mapped = specs.map(spec => ({ name: PREFIX + spec.verb, description: \`Can \${spec.verb}.\`, inputSchema: {} }));
        const tool = (name: string) => ({ name, description: 'Helped.', inputSchema: {} });
        export const helped = tool(\`\${PREFIX}helped\`);
        export const hosted = (id: string) => ({ name: id, description: 'Host.', inputSchema: {} });
      `,
    });
    const scan = sourceCommands(root);
    expect(scan.tools.map(found => found.id).sort()).toEqual(['demo_attach', 'demo_detach', 'demo_helped']);
    expect(scan.declarations).toBe(3);
    expect(scan.unread).toEqual([{ file: 'packages/demo/src/tools.ts', line: 7 }]);
    expect(unaccounted(scan.unread)).toHaveLength(1);
  });

  it('collects nested argument names with their descriptions and values', () => {
    const found = argumentTexts({ properties: { list: { type: 'array', items: {
      properties: { color: { description: 'Text color.', enum: ['red'] } } } } } });
    expect([...found.keys()]).toEqual(['list', 'color']);
    expect([...found.get('color')!]).toEqual(['Text color.', 'One of red.']);
  });
});

describe('committed table', () => {
  it('has every required field, a tool id exactly on commands, and a stable order', () => {
    const { rows } = JSON.parse(readFileSync(join(REPO_ROOT, TABLE_FILE), 'utf8')) as { rows: Row[] };
    const bad = rows.filter(row => ![row.name, row.summary, row.package, row.firstVersion].every(value => value.trim())
      || row.toolCall !== (row.type === 'command' ? row.name : ''));
    expect(bad).toEqual([]);
    expect(new Set(rows.map(row => row.type))).toEqual(new Set(['command', 'feature', 'package']));
    const keys = rows.map(row => `${row.type}\0${row.name}`);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(keys.length);
  });
});
