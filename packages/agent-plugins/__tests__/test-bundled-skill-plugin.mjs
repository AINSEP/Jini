import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { validatePluginManifest } from '../dist/index.js';
import { assertNoConsumerNames } from '../../../scripts/lib/assert-no-consumer-names.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const unpublished = /(?:^|\/)(?:__tests__|node_modules|\.git|\.DS_Store|coverage|dist|\.cache)(?:\/|$)|\.(?:test|spec)\.[^/]*$|\.tsbuildinfo$/;
const pluginRef = /`([a-z0-9-]+)`\s+skill\s+in\s+the\s+`([a-z0-9.-]+)`\s+plugin\b/g;

export function testBundledPackage({ url, name, version }) {
  const root = fileURLToPath(new URL('..', url));
  const plugins = path.dirname(root.replace(/\/$/, ''));
  const bytes = file => readFile(path.join(root, file));
  const read = async file => (await bytes(file)).toString('utf8');
  const loadJson = async file => JSON.parse(await read(file));
  const main = `skills/${name}/SKILL.md`;
  const bundle = async () => ({
    manifest: await loadJson('plugin.json'),
    names: Object.keys((await loadJson('sources.json')).skills),
    router: await read(main),
    read,
  });

  async function payload() {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return entries.filter(entry => entry.isFile())
      .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
      .filter(file => !unpublished.test(file)).sort();
  }

  test('validates with the compiled validator and resolves isolated public subpaths', async () => {
    const manifest = await loadJson('plugin.json');
    assert.equal(validatePluginManifest({ value: manifest }), true);
    assert.equal(manifest.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, version);
    assert.equal(manifest.extensions.jini.id, `jini/${name}`);
    const { extensions, ...portable } = manifest;
    assertNoConsumerNames(JSON.stringify(portable));
    assert.doesNotMatch(JSON.stringify(portable), /\bJini\b/i);
    assert.doesNotMatch(JSON.stringify(portable), /\bAINSEP\b/i);
    const resolve = createRequire(import.meta.url).resolve;
    assert.equal(resolve(`@jini-ai/agent-plugins/${name}`), path.join(root, 'plugin.json'));
    assert.equal(resolve(`@jini-ai/agent-plugins/${name}/${main}`), path.join(root, main));
  });

  test('has complete skill provenance, valid skill entrypoints and recorded upstream license hashes', async () => {
    const index = await loadJson('sources.json');
    const dirs = await readdir(path.join(root, 'skills'), { withFileTypes: true });
    assert.ok(dirs.every(dir => dir.isDirectory()));
    assert.deepEqual(dirs.map(dir => dir.name).sort(), Object.keys(index.skills).sort());
    const indexed = [];
    for (const [skill, entry] of Object.entries(index.skills)) {
      const prefix = `skills/${skill}/`;
      const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(await read(prefix + 'SKILL.md'))?.[1];
      assert.ok(header, `${skill}: missing frontmatter`);
      const match = /^name:[ \t]*(?:"([^"]+)"|'([^']+)'|([a-z0-9-]+))[ \t]*$/m.exec(header);
      assert.equal(match?.slice(1).find(Boolean), skill, `${skill}: name mismatch`);
      for (const [rel, sha] of Object.entries(entry.files)) {
        assert.ok(rel.split('/').every(part => part && part !== '.' && part !== '..'), rel);
        const file = prefix + rel;
        indexed.push(file);
        assert.equal(sha256(await bytes(file)), sha, file);
      }
    }
    assert.deepEqual(indexed.sort(), (await payload()).filter(file => file.startsWith('skills/')));
    const notices = await read('THIRD_PARTY_NOTICES.md');
    for (const item of index.upstreams) {
      assert.match(item.license_sha256, /^[0-9a-f]{64}$/);
      assert.ok(notices.includes(item.repo) && notices.includes(item.sha), item.repo);
    }
  });

  test('includes legal files, changelog and a router within the size cap', async () => {
    for (const file of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'CHANGELOG.md']) {
      assert.ok((await bytes(file)).length, file);
    }
    assert.ok((await bytes(main)).length <= 4096);
    assert.match(await read('README.md'), /scripts\/sync-agentic-plugins\.sh/);
  });

  test('ships the public payload and excludes test and exporter inputs from the tarball', async t => {
    const scratch = await mkdtemp(path.join(tmpdir(), 'agent-plugin-pack-'));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const [{ filename }] = JSON.parse(execFileSync('npm', [
      'pack', '--offline', '--ignore-scripts', '--json', '--cache', path.join(scratch, 'cache'),
      '--pack-destination', scratch,
    ], { cwd: plugins, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', npm_config_update_notifier: 'false' } }));
    const files = execFileSync('tar', ['-tzf', path.join(scratch, filename)], {
      encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' },
    }).trim().split('\n');
    const prefix = `package/${name}/`;
    const included = files.filter(file => file.startsWith(prefix)).map(file => file.slice(prefix.length)).sort();
    assert.deepEqual(included, await payload());
    assert.ok(!files.some(file => /(?:plugin-export\.json|sync-agentic-plugins\.sh)$/.test(file)));
  });

  test('seals the complete plugin in the release catalog', async () => {
    const catalog = await loadJson('../../plugin-catalog/catalog.json');
    const entry = catalog.find(item => item.kind === 'agent' && item.id === name);
    assert.equal(entry?.pluginVersion, version, `catalog has stale ${name} metadata`);
    const files = await payload();
    assert.deepEqual(Object.keys(entry.expectedDigests).sort(), files);
    for (const file of files) {
      assert.equal(entry.expectedDigests[file], `sha256-${sha256(await bytes(file))}`, file);
    }
  });

  test('resolves textual cross-plugin references without duplicating skill names', async () => {
    const owners = new Map();
    for (const plugin of await readdir(plugins, { withFileTypes: true })) {
      if (!plugin.isDirectory()) continue;
      const skills = path.join(plugins, plugin.name, 'skills');
      const dirs = await readdir(skills, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const dir of dirs.filter(item => item.isDirectory())) {
        const present = await readFile(path.join(skills, dir.name, 'SKILL.md')).then(() => true, error => {
          if (error.code === 'ENOENT') return false;
          throw error;
        });
        if (present) {
          assert.ok(!owners.has(dir.name), `duplicate skill ${dir.name} owned by ${owners.get(dir.name)} and ${plugin.name}`);
          owners.set(dir.name, plugin.name);
        }
      }
    }
    for (const file of (await payload()).filter(file => /^skills\/.*\.(?:md|mdx|markdown)$/.test(file))) {
      for (const [, skill, plugin] of (await read(file)).matchAll(pluginRef)) {
        assert.equal(owners.get(skill), plugin, `${file}: ${skill} in ${plugin}`);
      }
    }
  });

  return bundle;
}
