import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { main } from '../release-prep.js';

const fixture = vi.hoisted(() => ({ separate: true }));
vi.mock('node:child_process', () => ({
  execFileSync: (command: string, args: string[]) => {
    if (command !== 'git') throw new Error('Unexpected process');
    return args[0] === 'log' ? 'base' : '';
  },
}));
vi.mock('node:fs', () => ({
  existsSync: () => false,
  readFileSync: (path: string) => {
    if (path.endsWith('pnpm-lock.yaml')) return '';
    const name = path.split('/').at(-2);
    return JSON.stringify({ name: '@jini-ai/' + name, version: name === 'forms' && fixture.separate ? '0.8.0' : '1.0.0' });
  },
}));
vi.mock('../lib/agent-plugin-packages.js', () => ({ agentPluginPackages: [], AGENT_PLUGINS_ROOT: 'plugins', changesAgentPluginPayload: vi.fn() }));
vi.mock('../lib/pack-jini-packages.js', () => ({
  discoverJiniPackages: ({ workspaceRoot }: { workspaceRoot: string }) =>
    new Map(['core', 'forms', 'ui'].map(name => [name, { dir: join(workspaceRoot, 'packages', name) }])),
}));
vi.mock('../lib/release-prep-plan.js', async importOriginal => {
  const plan = await importOriginal<typeof import('../lib/release-prep-plan.js')>();
  return { ...plan, foldChangelog: vi.fn(plan.foldChangelog) };
});
import { foldChangelog } from '../lib/release-prep-plan.js';

it.each([true, false])('prepares package notes only for a split release (split = %s)', separate => {
  fixture.separate = separate;
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    vi.mocked(foldChangelog).mockClear();
    main(['1.0.1', '--dry-run']);
    const notes = vi.mocked(foldChangelog).mock.results.map(result => result.value).join('\n');
    if (!separate) return expect(notes).not.toContain('Stayed');
    expect(log.mock.calls.flat().join('\n')).toContain('packages/core/CHANGELOG.md');
    expect(notes).toContain('Moved from 1.0.0 to 1.0.1');
    expect(notes).toContain('@jini-ai/core');
    expect(notes).toContain('@jini-ai/ui');
    expect(notes).toContain('Stayed');
    expect(notes).toContain('@jini-ai/forms@0.8.0');
    expect(notes).toContain('independent version');
  } finally {
    log.mockRestore();
  }
});
