import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { assertNoConsumerNames } from '../../../../scripts/lib/assert-no-consumer-names.mjs';

/**
 * @file Pins the host-neutral google-workspace skill text, manifest and contribution files after
 * the move from the CMS host's bundled `content/agent-plugins/google-workspace` (plan v2 §5.1). The CMS host's own
 * tool names, admin paths and OAuth callback route moved to the CMS host's overlay
 * (`content/agent-plugin-overlays/google-workspace`), whose test checks them against the CMS host's tools.
 * Frozen identifiers (the `jini-*.json` contracts, `JINI_GOOGLE_*` config names, the
 * `_jini_submission_id` / `_jini_submitted_at` sheet columns, publisher id) stay as they were.
 */
const root = path.resolve(import.meta.dirname, '..');
const skillDir = path.join(root, 'skills/google-workspace');
const references = ['connection.md', 'form-delivery.md', 'sheets.md', 'troubleshooting.md'];
const contributionFiles = ['jini-admin-surfaces.json', 'jini-agent-tools.json', 'jini-connections.json', 'jini-form-destinations.json'];

const read = file => readFileSync(path.join(root, file), 'utf8');
const readJson = file => JSON.parse(read(file));
const skill = () => read('skills/google-workspace/SKILL.md');

/** SKILL.md and every reference, each with its name for assertion messages. */
function skillTexts() {
  return [{ name: 'SKILL.md', text: skill() },
    ...references.map(name => ({ name, text: read(`skills/google-workspace/references/${name}`) }))];
}

test('the manifest keeps its publisher id, products and credential cards; its prose names no host', () => {
  const manifest = readJson('plugin.json');
  const host = manifest.extensions.jini;
  assert.equal(manifest.name, 'google-workspace');
  assert.equal(host.id, 'jini/google-workspace');
  assert.deepEqual(host.provides, ['api-connection:google-workspace', 'form-destination:google-sheets']);
  assert.deepEqual(host.credentialCards.map(card => card.target), ['google-workspace-sign-in', 'google-workspace-oauth-client']);
  assertNoConsumerNames(`${manifest.description} ${host.summary}`);
  assert.match(manifest.description, /drive\.file permission, never the whole Drive/);
  assert.deepEqual(readJson('mcp.json').mcpServers, {});
  assert.deepEqual(readJson('products.json').products.map(product => product.id), ['sheets']);
});

// Recorded debt (plan v2 §5.1): only the CMS host consumes the own-client card, so its callback route stays
// literal, with no templating. A second host needs its own card under its own extensions key.
test('the own-client card still names the callback route the CMS host serves (recorded debt)', () => {
  const card = readJson('plugin.json').extensions.jini.credentialCards[1];
  assert.match(card.keyHint, /\/api\/agent-plugins\/connections\/oauth\/callback/);
});

test('every reference is linked from SKILL.md, and none is orphaned', () => {
  assert.deepEqual(readdirSync(path.join(skillDir, 'references')).sort(), references);
  const text = skill();
  for (const reference of references) assert.ok(text.includes(`(references/${reference})`), reference);
});

test('the skill and references use shared credential tools without host-specific names, admin paths, routes or products', () => {
  const hostOnly = [/agent_plugin_/, /plugins_set_enabled/, /p_google_workspace__/, /Admin →/, /Agent Plugins →/, /\/api\/agent-plugins/];
  for (const { name, text } of skillTexts()) {
    assertNoConsumerNames(text, name);
    for (const banned of hostOnly) assert.doesNotMatch(text, banned, name);
  }
  assert.match(skill(), /\*\*Follow the host guidance first\.\*\*/);
});

test('portable references describe capabilities while the contribution keeps frozen identifiers', () => {
  const delivery = read('skills/google-workspace/references/form-delivery.md');
  const connection = read('skills/google-workspace/references/connection.md');
  assert.match(delivery, /reserved submission-id column, the reserved submission-time column/);
  assertNoConsumerNames(delivery);
  assert.match(connection, /browser API key and application ID/);
  assertNoConsumerNames(connection);
  for (const text of [skill(), connection]) assert.match(text, /google-workspace-oauth-client/);
  const connectionContract = readJson('jini-connections.json').connections[0];
  assert.equal(connectionContract.clients.web.clientIdEnv, 'JINI_GOOGLE_WORKSPACE_OAUTH_WEB_CLIENT_ID');
});

test('the safety rules are still stated', () => {
  const text = skill();
  assert.match(text, /never ask\s+the person to pick between sign-in and a key/);
  assert.match(text, /Never offer to replace a working sign-in or saved app unless asked/);
  assert.match(text, /Never ask for a secret in chat/);
  assert.match(text, /\*\*A pasted spreadsheet link grants nothing\.\*\*/);
  assert.match(text, /only for \*\*`drive\.file`\*\*/);
  assert.match(text, /Never repeat an append, create or copy just because the answer was lost/);
  assert.match(read('skills/google-workspace/references/connection.md'), /Never tell the person\s+revocation succeeded unless this site said "confirmed"/);
});

// Drift guard: markdown cannot fail a build, so a renamed or removed tool would leave the skill
// telling every agent to call something that does not exist.
test('every tool the skill cites is declared, and every declared tool is cited', () => {
  const declared = new Set(readJson('jini-agent-tools.json').tools.map(tool => tool.name));
  const cited = new Set();
  for (const { text } of skillTexts()) {
    for (const match of text.matchAll(/`((?:sheets_[a-z0-9_]*[a-z0-9])|account_info)(?=[` {(])/g)) cited.add(match[1]);
  }
  assert.deepEqual([...cited].filter(name => !declared.has(name)).sort(), [], 'cited but not declared');
  assert.deepEqual([...declared].filter(name => !cited.has(name)).sort(), [], 'declared but never explained');
});

// Cross-slice check: the runtime modules move in their own slice; this goes green once both land.
test('every module path a contribution file declares exists in the plugin folder', () => {
  const modules = [
    ...readJson('jini-agent-tools.json').tools.map(tool => tool.module),
    ...readJson('jini-connections.json').connections.map(connection => connection.module),
    ...readJson('jini-form-destinations.json').destinations.map(destination => destination.module),
    ...readJson('jini-admin-surfaces.json').surfaces.flatMap(surface => [surface.entry, surface.handlerModule, ...surface.files]),
  ];
  for (const file of contributionFiles) assert.ok(existsSync(path.join(root, file)), file);
  assert.deepEqual([...new Set(modules)].filter(file => !existsSync(path.join(root, file))).sort(), []);
});
