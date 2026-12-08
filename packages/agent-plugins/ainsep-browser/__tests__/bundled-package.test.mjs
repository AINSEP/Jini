import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => readFile(path.join(root, file), 'utf8');
const skillPath = 'skills/ainsep-browser/SKILL.md';

test('ships the portable manifest, stdio launcher and one browser skill without the companion or extension', async () => {
  assert.deepEqual((await readdir(root)).sort(), ['CHANGELOG.md', '__tests__', 'launch-mcp.mjs', 'mcp.json', 'plugin.json', 'skills']);
  assert.deepEqual(await readdir(path.join(root, 'skills')), ['ainsep-browser']);
  assert.deepEqual(await readdir(path.dirname(path.join(root, skillPath))), ['SKILL.md']);
  const manifest = JSON.parse(await read('plugin.json'));
  assert.equal(manifest.name, 'ainsep-browser');
  assert.equal(manifest.version, '0.7.0');
  assert.equal(manifest.extensions.jini.id, 'jini/ainsep-browser');
  assert.ok(manifest.keywords.includes('browser'));
  assert.match(await read('CHANGELOG.md'), /\n## 0\.7\.0\n/);
  assert.deepEqual(JSON.parse(await read('mcp.json')).mcpServers, {
    'ainsep-browser': { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/launch-mcp.mjs'] },
  });
});

test('the skill documents source setup, shared-tab actions and recovery', async () => {
  const skill = await read(skillPath);
  assert.match(skill, /^---\nname: ainsep-browser\ndescription: Use the AINSEP MCP companion/);
  for (const instruction of [
    'https://github.com/AINSEP/ainsep-in-browsers', 'npm run build:dev', 'install <extension-id>',
    '--browser firefox', 'bridgeVersion', 'Settings → Companion', 'browser_request_tab',
    'browser_snapshot', 'browser_handoff', 'browser_verify', 'browser_release_tab', 'browser_batch',
    'When steps are known up front, send them as one batch; break out only to look at a result before branching.',
  ]) assert.ok(skill.includes(instruction), instruction);
});

async function isolatedHome(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'ainsep-launcher-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const localAppData = path.join(home, 'AppData', 'Local');
  const discovery = process.platform === 'win32'
    ? path.join(localAppData, 'ainsep', 'companion.json')
    : path.join(home, '.local', 'share', 'ainsep', 'companion.json');
  return {
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: localAppData },
    discovery, entry: path.join(home, 'registered companion.mjs'), node: process.execPath,
  };
}

async function register(fixture, overrides = {}) {
  const { discovery, entry, node } = fixture;
  await mkdir(path.dirname(discovery), { recursive: true });
  await writeFile(discovery, JSON.stringify({ schema: 1, bridgeVersion: 14, node, entry, ...overrides }));
}

async function launch({ env }, { args = [], input = '' } = {}) {
  const mcp = JSON.parse(await read('mcp.json')).mcpServers['ainsep-browser'];
  // Expand the manifest path like a client does and use this test runner's Node regardless of PATH.
  const commandArgs = mcp.args.map((arg) => arg.replace('${PLUGIN_ROOT}', root));
  const result = spawnSync(process.execPath, [...commandArgs, ...args], { env, input, encoding: 'utf8', timeout: 5_000 });
  assert.ifError(result.error);
  return result;
}

function assertSetupFailure({ status, stdout, stderr, reason }) {
  assert.equal(status, 1);
  assert.equal(stdout, '', 'stderr is separate from the MCP stream');
  assert.match(stderr, reason);
  assert.match(stderr, /https:\/\/github\.com\/AINSEP\/ainsep-in-browsers/);
  assert.match(stderr, /npm ci.*npm run build:dev/);
  assert.match(stderr, /node src\/companion\/ainsep\.mjs install <extension-id>/);
}

test('the launcher explains how to install AINSEP when no companion is registered', async (t) => {
  const result = await launch(await isolatedHome(t));
  assertSetupFailure({ ...result, reason: /^No AINSEP companion is registered\./ });
});

test('the launcher asks for a reinstall without echoing an invalid discovery file', async (t) => {
  const fixture = await isolatedHome(t);
  await register(fixture);
  await writeFile(fixture.discovery, '{ private-discovery-content');
  const result = await launch(fixture);
  assertSetupFailure({ ...result, reason: /^Invalid AINSEP companion discovery file\./ });
  assert.doesNotMatch(result.stderr, /private-discovery-content|SyntaxError/);
});

test('the launcher refuses an outdated bridge and explains how to update', async (t) => {
  const fixture = await isolatedHome(t);
  await register(fixture, { bridgeVersion: 13 });
  const result = await launch(fixture);
  assertSetupFailure({ ...result, reason: /^Update AINSEP\. This plugin needs bridge version 14 or later\./ });
});

test('the launcher identifies a missing companion entry without printing a Node stack', async (t) => {
  const fixture = await isolatedHome(t);
  await register(fixture);
  const result = await launch(fixture);
  assertSetupFailure({ ...result, reason: /^The registered AINSEP companion entry file is missing\./ });
  assert.doesNotMatch(result.stderr, /registered companion\.mjs|MODULE_NOT_FOUND/);
});

test('the launcher identifies an unusable registered Node executable without echoing its path', async (t) => {
  const fixture = await isolatedHome(t);
  await writeFile(fixture.entry, '');
  await register(fixture, { node: path.join(path.dirname(fixture.entry), 'private-missing-node') });
  const result = await launch(fixture);
  assertSetupFailure({ ...result, reason: /^Could not start the registered Node executable for AINSEP\./ });
  assert.doesNotMatch(result.stderr, /private-missing-node|ENOENT/);
});

test('the launcher passes MCP stdin and arguments to the registered entry and preserves stdout and exit status', async (t) => {
  const fixture = await isolatedHome(t);
  await register(fixture);
  await writeFile(fixture.entry, `
    import { readFileSync } from 'node:fs';
    process.stdout.write(JSON.stringify({ args: process.argv.slice(2), input: readFileSync(0, 'utf8') }));
    process.exitCode = 7;
  `);
  const input = '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n';
  const result = await launch(fixture, { args: ['--example', 'two words'], input });
  assert.equal(result.status, 7);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), { args: ['mcp', '--example', 'two words'], input });
});
