import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

// The face ships know-how only; the folder walk below is what the assembler ships (tests excluded).
const root = path.resolve(import.meta.dirname, '..');
// Read as data, never imported: the face must name the provider it is the assistant face of.
const providerManifestPath = path.resolve(root, '../../provider-plugins/src/diagram-dagre/jini.plugin.json');
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const readSkill = () => readFile(path.join(root, 'skills/diagrams/SKILL.md'), 'utf8');

/** Every file this plugin ships, as forward-slash paths relative to the plugin root. */
async function shippedFiles() {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile())
    .map(entry => path.relative(root, path.join(entry.parentPath ?? entry.path, entry.name)).split(path.sep).join('/'))
    .filter(file => !file.split('/').includes('__tests__')).sort();
}

test('ships one skill and a manifest: no MCP server, no code', async () => {
  assert.deepEqual(await shippedFiles(), ['plugin.json', 'skills/diagrams/SKILL.md']);
});

test('the face links to the diagram provider by local id and never reuses its publisher id', async () => {
  const manifest = await readJson(path.join(root, 'plugin.json'));
  const provider = await readJson(providerManifestPath);
  assert.equal(manifest.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(manifest.name, 'diagrams');
  assert.equal(manifest.extensions.jini.id, 'jini/diagrams-agent');
  assert.equal(manifest.extensions.jini.providerPlugin, provider.id);
  assert.notEqual(manifest.extensions.jini.id, provider.extensions.jini.id);
  assert.deepEqual(Object.keys(manifest.extensions), ['jini']);
});

// Capability lookup and automatic-use ranking read `provides`; the name is the browser provider
// kind the provider declares, never a second diagram vocabulary.
test('the face provides the diagram capability its provider draws', async () => {
  const manifest = await readJson(path.join(root, 'plugin.json'));
  const provider = await readJson(providerManifestPath);
  assert.deepEqual(manifest.extensions.jini.provides, [provider.browserProviders[0].kind]);
  assert.deepEqual(manifest.extensions.jini.provides, ['diagram']);
});

test('keywords are nonempty strings that a diagram request finds', async () => {
  const { keywords } = await readJson(path.join(root, 'plugin.json'));
  assert.ok(keywords.every(keyword => typeof keyword === 'string' && keyword.trim() === keyword && keyword.length > 0));
  assert.equal(new Set(keywords).size, keywords.length);
  for (const keyword of ['diagram', 'er-diagram', 'flowchart', 'journey', 'diagram-spec']) assert.ok(keywords.includes(keyword), keyword);
});

test('the skill teaches discovery, the DiagramSpec, short labels and an ER example in 80-120 lines', async () => {
  const skill = await readSkill();
  const lines = skill.split('\n').length;
  assert.ok(lines >= 80 && lines <= 120, `${lines} lines`);
  assert.match(skill, /^---\nname: diagrams\n/);
  assert.match(skill, /`search_components` with `"diagram"`/);
  assert.match(skill, /`describe_component`/);
  assert.match(skill, /`DiagramSpec`/);
  assert.match(skill, /fromRow/);
  assert.match(skill, /toRow/);
  assert.match(skill, /foreign key/i);
  assert.match(skill, /Never paste SVG, HTML, Mermaid or Graphviz code/);
});
