import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Validator } from '@cfworker/json-schema';
import { createAgentPluginToolProjection, createIssuedTokenMemories, parseAgentPluginToolsFile } from '@jini-ai/agent-plugins/lifecycle/tools';
import { compileCommandValidator } from '@jini-ai/core/tool-command-validation';
import { buildPluginContributionToolRegistrations, createPluginContributionRegistry, pluginToolIdFor } from '@jini-ai/plugins/host';

test('every bundled Sheets tool preserves a shape-valid example through manifest parsing', async () => {
  const raw = await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8');
  const result = parseAgentPluginToolsFile({ raw });
  assert.equal(result.ok, true);

  const missingOrRejected = result.descriptors.filter(({ name, inputSchema }) => {
    if (name === 'account_info') return false; // This pinned declaration uses a generated connectionRef.
    const [example] = inputSchema.examples ?? [];
    return !example || !new Validator(structuredClone(inputSchema), '2020-12', false).validate(example).valid;
  });

  assert.deepEqual(missingOrRejected.map(({ name }) => name), []);

  for (const { name: id, inputSchema } of result.descriptors) {
    const command = compileCommandValidator({ id, inputSchema });
    const { inputExample } = command.descriptor;
    if (id !== 'account_info') assert.deepEqual(inputExample, inputSchema.examples[0], id);
    assert.deepEqual(command.validate(inputExample), [], id);
    assert.equal(new Validator(structuredClone(inputSchema), '2020-12', false).validate(inputExample).valid, true, id);
  }
});

test('published Google Workspace tool registrations carry examples separately from their input schemas', async () => {
  const pluginId = 'google-workspace';
  const raw = await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8');
  const parsed = parseAgentPluginToolsFile({ raw });
  assert.equal(parsed.ok, true);

  const contributions = createPluginContributionRegistry({});
  const projection = createAgentPluginToolProjection({ registry: contributions, toolIdFor: pluginToolIdFor,
    issuedTokens: createIssuedTokenMemories(), capabilities: () => assert.fail('projection must not invoke a tool') });
  const loaded = await Promise.all(parsed.descriptors.map(async descriptor => ({ pluginId, descriptor,
    module: (await import(new URL(`../${descriptor.module}`, import.meta.url))).default })));
  const before = JSON.parse(raw).tools;
  assert.deepEqual(projection.sync({ loaded, refusals: [] }).refusals, []);
  const registrations = buildPluginContributionToolRegistrations({ contributions, metadata: {},
    isEnabled: async () => true, resolveAuth: async () => null });
  assert.equal(registrations.length, before.length);

  for (const tool of before) {
    const id = pluginToolIdFor({ pluginId, name: tool.name });
    const { descriptor } = registrations.find(({ descriptor }) => descriptor.id === id);
    const { examples, ...schemaWithoutExamples } = tool.inputSchema;
    assert.deepEqual(descriptor.inputSchema, schemaWithoutExamples, id);
    if (examples === undefined) {
      assert.equal(Object.hasOwn(descriptor, 'inputExample'), false, id);
    } else {
      assert.deepEqual(descriptor.inputExample, examples[0], id);
      assert.deepEqual(compileCommandValidator(descriptor).validate(descriptor.inputExample), [], id);
    }
  }
});
