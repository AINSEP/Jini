import { afterEach, expect, test } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentPluginLayout } from '../../layout.js';
import { createSeedBundledModule } from '../../seed-bundled.js';
import { BUNDLED_SEED_RECORDS_FILENAME } from '../../seed-record.js';
import { ports } from '../test-support.js';
import { forceRemove } from '../fixtures/force-remove.js';

const temporaries: string[] = [];
afterEach(async () => { for (const dir of temporaries.splice(0)) await forceRemove(dir); });

async function fixture(sourceName = 'bundled') {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'seed-record-')));
  temporaries.push(temp);
  const sourceRoot = path.join(temp, sourceName);
  const skill = path.join(sourceRoot, 'keeper', 'skills', 'keeper', 'SKILL.md');
  await fs.mkdir(path.dirname(skill), { recursive: true });
  await fs.writeFile(path.join(sourceRoot, 'keeper', 'plugin.json'), JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'keeper', version: '1.0.0' }));
  await fs.writeFile(skill, 'guidance A\n');
  const fixedTime = new Date('2026-01-01T00:00:00Z');
  await fs.utimes(skill, fixedTime, fixedTime);

  const reads: string[] = [];
  const readFile = ports.filesystem.readFile;
  const filesystem = { ...ports.filesystem, readFile: (async (...args: Parameters<typeof readFile>) => {
    if (String(args[0]).startsWith(sourceRoot)) reads.push(String(args[0]));
    return readFile(...args);
  }) as typeof readFile };
  const layout = createAgentPluginLayout({ root: path.join(temp, 'plugins') });
  const workspace = layout.forWorkspace({ workspaceId: 'ws' });
  const { seedBundledAgentPlugins } = createSeedBundledModule({ ...ports, filesystem, layout, onEvent: () => undefined });

  /** One boot; `packed` says whether any shipped file was read. */
  async function boot(optional: { sourceVersion?: string } = {}) {
    reads.length = 0;
    const report = await seedBundledAgentPlugins({ layout, workspaceId: 'ws', sourceRoot }, optional);
    const [outcome] = report.outcomes;
    if (outcome?.status !== 'seeded') throw new Error(`seed failed: ${JSON.stringify(report)}`);
    return { ...outcome, packed: reads.length > 0 };
  }
  return { boot, skill, fixedTime, workspace };
}

test('an unchanged bundled plugin is not packed again, and still gets its activation and ledger entry', async () => {
  const { boot, workspace } = await fixture();
  const first = await boot();
  await fs.rm(path.join(workspace.root, 'activations.json'));
  await fs.rm(path.join(workspace.root, 'bundled-digests.json'));
  expect(await boot()).toMatchObject({ packed: false, archiveDigest: first.archiveDigest, activationRecorded: true });
  expect(await fs.readFile(path.join(workspace.root, 'bundled-digests.json'), 'utf8')).toContain(first.archiveDigest);
});

test('a same-size source edit with its mtime restored, an edited installed copy and a damaged record all repack', async () => {
  const { boot, skill, fixedTime, workspace } = await fixture();
  const first = await boot();
  await fs.writeFile(skill, 'guidance B\n');
  await fs.utimes(skill, fixedTime, fixedTime);
  const second = await boot();
  expect(second.packed).toBe(true);
  expect(second.archiveDigest).not.toBe(first.archiveDigest);

  const folder = path.join(workspace.pluginPackagesDir({ pluginId: 'keeper' }), second.archiveDigest, 'skills', 'keeper');
  await fs.chmod(path.join(folder, 'SKILL.md'), 0o644);
  await fs.writeFile(path.join(folder, 'SKILL.md'), 'guidance C\n');
  expect((await boot()).packed).toBe(true);
  expect(await fs.readFile(path.join(folder, 'SKILL.md'), 'utf8')).toBe('guidance B\n');

  expect((await boot()).packed).toBe(false);
  await fs.writeFile(path.join(workspace.root, BUNDLED_SEED_RECORDS_FILENAME), '{not json');
  expect((await boot()).packed).toBe(true);
});

test('sources inside an asar archive are skipped only for a named build', async () => {
  const { boot } = await fixture('app.asar');
  await boot();
  expect((await boot()).packed).toBe(true);
  await boot({ sourceVersion: '1' });
  expect((await boot({ sourceVersion: '1' })).packed).toBe(false);
  expect((await boot({ sourceVersion: '2' })).packed).toBe(true);
});
