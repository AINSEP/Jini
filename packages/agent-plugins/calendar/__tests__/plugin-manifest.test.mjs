import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAgentPluginLayout, createAgentPluginLifecycle } from '@jini-ai/agent-plugins/lifecycle';
import { parseAgentPluginManifest, readAgentPluginExtension } from '@jini-ai/agent-plugins/manifest';
import { forceRemove } from '../../dist/lifecycle/__tests__/fixtures/force-remove.js';
import { ports } from '../../dist/lifecycle/__tests__/test-support.js';
import pkg from '../../package.json' with { type: 'json' };
import value from '../plugin.json' with { type: 'json' };
import { assertNoConsumerNames } from '../../../../scripts/lib/assert-no-consumer-names.mjs';

test('portable calendar identity and neutral extensions survive manifest parsing', () => {
  const result = parseAgentPluginManifest({ value });
  assert.equal(result.ok, true, result.errors?.join('\n'));
  const { manifest } = result;
  assert.equal(manifest.name, 'calendar');
  assert.equal(manifest.id, 'jini/calendar');
  assert.deepEqual(manifest.provides, ['calendar', 'calendar.event-source']);
  assert.equal(manifest.displayName, 'Calendar');
  assert.equal(manifest.summary, 'Keep events in this workspace and expand recurring ones.');
  assert.equal(manifest.description, 'Stores calendar events in this workspace, expands their recurrence, and shows them in the host’s calendar page.');
  assert.deepEqual(Object.keys(value.extensions), ['jini']);
});

test('the calendar page declares an optional week start from Sunday through Saturday', () => {
  const { options } = value.extensions.jini.page;
  assert.deepEqual(options.properties.weekStart, {
    type: 'integer',
    minimum: 0,
    maximum: 6,
    description: 'First day of the week, Sunday (0) through Saturday (6). Defaults to the display locale.',
  });
  assert.equal(options.required, undefined);
  assert.equal(options.properties.weekStart.default, undefined);
});

test('hosts may supply their own navigation extension', () => {
  const namespace = 'com.example.host';
  const calendar = {
    route: '/calendar', html: 'ui/calendar.html',
    nav: { label: 'Calendar', slot: 'main', order: 40, icon: 'calendar-line' },
  };
  const { manifest } = parseAgentPluginManifest({
    value: { ...value, extensions: { ...value.extensions, [namespace]: { version: 1, calendar } } },
  });
  const host = readAgentPluginExtension({
    manifest, namespace, read: ({ value }) => value,
  });
  assert.equal(host.version, 1);
  assert.equal(host.calendar.route, '/calendar');
  assert.equal(host.calendar.html, 'ui/calendar.html');
  assert.deepEqual(host.calendar.nav, { label: 'Calendar', slot: 'main', order: 40, icon: 'calendar-line' });
});

test('the package ships Calendar as a universal manifest and asset subpath', () => {
  assert.equal(pkg.exports['./calendar'], './calendar/plugin.json');
  assert.equal(pkg.exports['./calendar/*'], './calendar/*');
  assert.equal(pkg.jini.entries['./calendar'], 'universal');
  assert.equal(pkg.jini.entries['./calendar/*'], 'universal');
  assert.ok(pkg.files.includes('calendar'));
  assert.ok(pkg.files.includes('!**/__tests__/**'));
});

test('a real bundled install discovers the calendar skill and excludes tests', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'calendar-install-'));
  // Successful installation freezes the package tree, so use the lifecycle fixture for cleanup.
  t.after(() => forceRemove(root));
  const layout = createAgentPluginLayout({ root });
  const lifecycle = createAgentPluginLifecycle({ ...ports, layout });
  const sourceDir = fileURLToPath(new URL('../', import.meta.url));
  const packed = await lifecycle.packAgentPluginDirectory({ sourceDir });
  assert.equal(packed.files.some(file => file.startsWith('__tests__/')), false);
  const installed = await lifecycle.installAgentPlugin({
    layout, workspaceId: 'calendar-test',
    archive: packed.bytes, expectedSha256: packed.sha256,
    archiveReader: lifecycle.createBundledSourceArchiveReader({}),
  });
  assert.equal(installed.id, 'jini/calendar');
  assert.deepEqual(installed.skills, [
    { name: 'calendar', skillPath: 'skills/calendar/SKILL.md' },
    { name: 'find-a-meeting-time', skillPath: 'skills/find-a-meeting-time/SKILL.md' },
    { name: 'plan-my-day', skillPath: 'skills/plan-my-day/SKILL.md' },
  ]);
});

test('documentation, skills and UI are independent of host products', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const file of await readdir(root, { recursive: true, withFileTypes: true })) {
    const name = path.relative(root, path.join(file.parentPath, file.name));
    if (!file.isFile() || !/^(README[.]md$|skills[\\/]|ui[\\/])/.test(name)) continue;
    const text = await readFile(path.join(root, name), 'utf8');
    assertNoConsumerNames(text, name);
    assert.doesNotMatch(text, /open[ -]?design/i, name);
    assert.doesNotMatch(text, /ainsep/i, name);
    assert.doesNotMatch(text, /\bom\b/i, name);
    assert.doesNotMatch(text, /\bgoogle\b/i, name);
    assert.doesNotMatch(text, /\bfullcalendar\b/i, name);
    assert.doesNotMatch(text, /\breact\b/i, name);
  }
});
