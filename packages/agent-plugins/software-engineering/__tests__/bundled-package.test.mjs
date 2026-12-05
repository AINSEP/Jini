import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validatePluginManifest } from '../../dist/index.js';

const root = path.resolve(import.meta.dirname, '..');
const read = file => readFile(path.join(root, file), 'utf8');
const skill = 'skills/software-engineering/SKILL.md';
const sources = async () => JSON.parse(await read('sources.json'));
const config = async () => JSON.parse(await read('../../../scripts/software-engineering.plugin-export.json'));

async function payloadFiles() {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile())
    .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter(file => !file.split('/').includes('__tests__')).sort();
}

test('the standard manifest resolves as an isolated package subpath with host metadata only in extensions', async () => {
  const manifest = JSON.parse(await read('plugin.json'));
  assert.equal(validatePluginManifest({ value: manifest }), true);
  assert.equal(manifest.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(manifest.name, 'software-engineering');
  assert.equal(manifest.version, '0.3.0');
  assert.deepEqual(manifest.extensions.jini, {
    id: 'jini/software-engineering', displayName: 'Software Engineering',
    summary: 'Helps write maintainable, secure, test-ready software with honest verification.',
    provides: ['software-engineering'],
  });
  const { extensions, ...portable } = manifest;
  assert.doesNotMatch(JSON.stringify(portable), /Tovu|AINSEP|tovu/);
  const resolve = createRequire(import.meta.url).resolve;
  assert.equal(resolve('@jini-ai/agent-plugins/software-engineering'), path.join(root, 'plugin.json'));
  assert.equal(resolve(`@jini-ai/agent-plugins/software-engineering/${skill}`), path.join(root, skill));
});

test('the source index accounts for every skill directory and file hash', async () => {
  const index = await sources();
  const dirs = await readdir(path.join(root, 'skills'), { withFileTypes: true });
  assert.ok(dirs.every(dir => dir.isDirectory()), 'skills/ should contain only skill directories');
  const names = dirs.map(dir => dir.name).sort();
  assert.deepEqual(names, Object.keys(index.skills).sort());
  const indexedFiles = [];
  for (const name of names) {
    const prefix = `skills/${name}/`;
    const text = await read(prefix + 'SKILL.md');
    const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
    assert.ok(header, `${name}: missing frontmatter`);
    const key = /^name:\s*(?:"([^"]+)"|'([^']+)'|([a-z0-9-]+))\s*$/m.exec(header);
    assert.equal(key?.slice(1).find(Boolean), name, `${name}: name mismatch`);
    for (const [rel, sha] of Object.entries(index.skills[name].files)) {
      assert.ok(rel.split('/').every(part => part && part !== '.' && part !== '..'), rel);
      const file = prefix + rel;
      indexedFiles.push(file);
      assert.equal(createHash('sha256').update(await readFile(path.join(root, file))).digest('hex'), sha, file);
    }
  }
  assert.deepEqual(indexedFiles.sort(), (await payloadFiles()).filter(file => file.startsWith('skills/')));
});

test('only portable first-party content is subject to host-text checks', async () => {
  const index = await sources();
  const forbidden = (await config()).forbidden_patterns.map(p => new RegExp(p));
  forbidden.push(/<AI_DEV_SHOP_ROOT>|ADS-memory|ADS_MEMORY_ROOT|\.claude\/commands|agents\/coordinator/);
  for (const [name, entry] of Object.entries(index.skills)) {
    if (!['router', 'ads-skill', 'ads-agent'].includes(entry.origin)) continue;
    for (const rel of Object.keys(entry.files)) {
      const file = `skills/${name}/${rel}`;
      const text = await read(file);
      for (const pattern of forbidden) assert.doesNotMatch(text, pattern, file);
    }
  }
  const entries = await readdir(root, { withFileTypes: true });
  assert.deepEqual(entries.filter(entry => entry.name !== 'skills' && entry.name !== '__tests__')
    .map(entry => entry.name).sort(), [
    'LICENSE', 'NOTICE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'plugin.json', 'sources.json',
  ]);
});

test('router and total payload fit the consumer budget', async () => {
  let total = 0;
  for (const file of await payloadFiles()) {
    const bytes = await readFile(path.join(root, file));
    total += bytes.length;
    if (file === skill) assert.ok(bytes.length <= 4096, `${file}: ${bytes.length}`);
  }
  assert.ok(total <= (await config()).budgets.total_bytes, `payload: ${total}`);
});

test('the npm tarball excludes upstream tests and the repo-only exporter inputs', async t => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'jini-software-engineering-pack-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const [{ filename }] = JSON.parse(execFileSync('npm', [
    'pack', '--offline', '--ignore-scripts', '--json', '--cache', path.join(scratch, 'cache'),
    '--pack-destination', scratch,
  ], { cwd: path.dirname(root), encoding: 'utf8' }));
  const files = execFileSync('tar', ['-tzf', path.join(scratch, filename)], { encoding: 'utf8' }).trim().split('\n');
  const included = files.filter(file => file.startsWith('package/software-engineering/'));
  assert.ok(included.includes(`package/software-engineering/${skill}`), 'npm tarball omitted the plugin router');
  assert.deepEqual(included.filter(file => /\/__tests__\/|\.(?:test|spec)\.[^/]+$/.test(file)), [],
    'npm tarball contains a test that the Jini packed-plugin gate rejects');
  assert.ok(!files.some(file => /software-engineering(?:-router\.md|\.plugin-export\.json)$/.test(file)),
    'npm tarball contains repo-only exporter inputs');
});

test('the release catalog identifies and seals this plugin version', async () => {
  const manifest = JSON.parse(await read('plugin.json'));
  const catalog = JSON.parse(await read('../../plugin-catalog/catalog.json'));
  const entry = catalog.find(item => item.kind === 'agent' && item.id === manifest.name);
  assert.equal(entry?.pluginVersion, manifest.version, 'catalog has stale software-engineering metadata');
  const files = (await payloadFiles()).filter(file => !/\.(?:test|spec)\.[^/]+$/.test(file));
  assert.deepEqual(Object.keys(entry.expectedDigests).sort(), files);
  for (const file of files) {
    const digest = createHash('sha256').update(await readFile(path.join(root, file))).digest('hex');
    assert.equal(entry.expectedDigests[file], `sha256-${digest}`, file);
  }
});

test('the distributed README describes the current payload and the active regeneration route', async () => {
  const manifest = JSON.parse(await read('plugin.json'));
  const readme = await read('README.md');
  assert.ok(readme.includes(manifest.version), `README does not describe release ${manifest.version}`);
  assert.ok(readme.includes('software-engineering.plugin-export.json'), 'README does not point to the active exporter config');
  assert.ok(!readme.includes('sync-software-engineering.mjs'), 'README points to the retired six-reference sync');
});

test('the nightly script runner does not invoke the retired six-reference sync test', async () => {
  const workspace = JSON.parse(await read('../../../package.json'));
  assert.ok(!workspace.scripts['test:scripts:node'].includes('sync-software-engineering.test.mjs'),
    'nightly still invokes the six-reference sync test after the reference tree was removed');
});

test('Vitest discovery leaves the vendored shadcn node:test fixture alone', () => {
  const resolve = createRequire(import.meta.url).resolve;
  const cli = path.join(path.dirname(resolve('vitest/package.json')), 'vitest.mjs');
  const fixture = 'software-engineering/skills/shadcn-ui/tests/tailwind-v4.test.mjs';
  const projects = { workspace: path.resolve(root, '../../..'), package: path.dirname(root) };
  const discovered = Object.fromEntries(Object.entries(projects).map(([name, cwd]) => {
    const listing = execFileSync(process.execPath, [cli, 'list', '--filesOnly', '--json', '--passWithNoTests',
      fixture], { cwd, encoding: 'utf8' });
    return [name, JSON.parse(listing)];
  }));
  assert.deepEqual(discovered, { workspace: [], package: [] },
    'Vitest must not collect the vendored node:test fixture');
});
