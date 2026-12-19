import manifest from './plugin.json' with { type: 'json' };
import { actions, approveAndApply, planControl } from './controls.mjs';
import { controlInventory, getStates, inventory, listAreas, listDevices, listEntities } from './inventory.mjs';

const string = pattern => ({ type: 'string', minLength: 1, maxLength: 230, ...(pattern && { pattern }) });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const connectionRef = string();
const paging = { offset: integer(0, 1_000_000), limit: integer(1, 12) };
const area = { area_id: string('^[\\w.:-]+$') };
const entity = { entity_id: string('^[a-z0-9_]+\\.[a-z0-9_]+$') };
const filters = { ...area, ...entity, device_id: string('^[\\w.:-]+$'), domain: string('^[a-z0-9_]+$') };
const choiceFields = {
  set_temperature: { temperature: { type: 'number', minimum: -100, maximum: 300 }, unit: { enum: ['C', 'F'] } },
  set_brightness: { brightness_pct: { type: 'number', minimum: 0, maximum: 100 } },
};

function object(properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false };
}

function controlInput(name) {
  const properties = { ...entity, ...choiceFields[name] };
  return object(properties, Object.keys(properties));
}

/** The host binds connection, transport and approval to the authenticated workspace. */
export function createHomeAssistantMcpServer({ createMcpToolServer, withConnection, approve }) {
  const tool = (name, description, fields, required, run, read = true) => ({
    name, description, inputSchema: object({ connectionRef, ...fields }, ['connectionRef', ...required]),
    annotations: { readOnlyHint: read, openWorldHint: true },
    handler: ({ args: { connectionRef, ...input }, ctx }) =>
      withConnection({ connectionRef, signal: ctx.signal }, request => run(request, input, { connectionRef, signal: ctx.signal })),
  });
  const readTool = (name, description, fields, list) =>
    tool(name, description, fields, [], async (request, input) => list(await inventory(request), input));
  const names = Object.keys(actions);
  const review = tool('review_control', 'Resolve an exact control target for review.', {
    control: { oneOf: names.map(name => object({ name: { const: name }, arguments: controlInput(name) }, ['name', 'arguments'])) },
  }, ['control'], async (request, { control }) => (await planControl(request, control.name, control.arguments)).review);
  const controls = names.map(name => tool(name, actions[name].label, {
    arguments: controlInput(name), fingerprint: string('^[a-f0-9]{64}$'),
  }, ['arguments', 'fingerprint'], (request, input, context) => approveAndApply({
    request, name, input: input.arguments, fingerprint: input.fingerprint,
    approve: effect => approve({ ...context, ...effect }),
  }), false));
  return createMcpToolServer({
    name: manifest.name, version: manifest.version, resolveBaseUrl: () => 'http://localhost',
    tools: [
      readTool('list_areas', 'List automation rooms.', paging, listAreas),
      readTool('list_devices', 'List devices and their room IDs.', { ...area, ...paging }, listDevices),
      readTool('list_entities', 'List entities and filter by room, device, and domain.', { ...filters, ...paging }, listEntities),
      readTool('get_states', 'Read current state for matching entities.', { ...filters, ...paging, state: string() }, getStates),
      readTool('control_inventory', 'List grant targets for device controls.', { offset: paging.offset }, controlInventory),
      review, ...controls,
    ],
  });
}
