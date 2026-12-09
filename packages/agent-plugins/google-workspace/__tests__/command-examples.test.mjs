import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Validator } from '@cfworker/json-schema';
import { buildAdminSurfaceActionTools, parseAdminSurfacesFile } from '@jini-ai/agent-plugins/admin-surfaces';
import { createAgentPluginToolProjection, createIssuedTokenMemories, parseAgentPluginToolsFile } from '@jini-ai/agent-plugins/lifecycle/tools';
import { createCommandValidation } from '@jini-ai/core/tool-command-validation';
import { buildPluginContributionToolRegistrations, createPluginContributionRegistry, pluginToolIdFor } from '@jini-ai/plugins/host';

const { compileCommandValidator, inspectCommand } = createCommandValidation(schema => new Validator(schema, '2020-12', false));

test('every bundled Sheets tool preserves a shape-valid example through manifest parsing', async () => {
  const raw = await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8');
  const result = parseAgentPluginToolsFile({ raw });
  assert.equal(result.ok, true);

  const missingOrRejected = result.descriptors.filter(({ inputSchema }) => {
    const [example] = inputSchema.examples ?? [];
    return !example || !new Validator(structuredClone(inputSchema), '2020-12', false).validate(example).valid;
  });

  assert.deepEqual(missingOrRejected.map(({ name }) => name), []);

  for (const { name: id, inputSchema } of result.descriptors) {
    const command = compileCommandValidator({ id, inputSchema });
    const { inputExample } = command.descriptor;
    assert.deepEqual(inputExample, inputSchema.examples[0], id);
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
    assert.ok(examples?.length, id);
    assert.deepEqual(descriptor.inputExample, examples[0], id);
    assert.deepEqual(compileCommandValidator(descriptor).validate(descriptor.inputExample), [], id);
  }
});

test('all real Google Workspace admin action registrations remain available with valid examples', async () => {
  const pluginId = 'google-workspace';
  const raw = await readFile(new URL('../jini-admin-surfaces.json', import.meta.url), 'utf8');
  const parsed = parseAdminSurfacesFile({ raw });
  assert.equal(parsed.ok, true);
  const ports = { handlersFor: () => assert.fail('conformance does not execute actions'), authorize: () => assert.fail('conformance does not authorize actions') };
  const additionalTools = buildAdminSurfaceActionTools({ ...ports, surfaces: parsed.descriptors.map(descriptor => ({ pluginId, descriptor })) });
  const contributions = createPluginContributionRegistry({});
  const projection = createAgentPluginToolProjection({ registry: contributions, toolIdFor: pluginToolIdFor,
    issuedTokens: createIssuedTokenMemories(), capabilities: () => assert.fail('conformance does not invoke plugins') });
  assert.deepEqual(projection.sync({ loaded: [], refusals: [], additionalTools }).refusals, []);
  const registrations = buildPluginContributionToolRegistrations({ contributions, metadata: {},
    isEnabled: async () => true, resolveAuth: async () => null });
  assert.equal(registrations.length, parsed.descriptors.reduce((count, surface) => count + surface.actions.length, 0));

  const problems = registrations.map(({ descriptor }) => inspectCommand(descriptor)).flatMap(contract =>
    'reason' in contract ? [contract.reason] : contract.command.validate(contract.descriptor.inputExample));
  assert.deepEqual(problems, []);
});
