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
  const review = tool('review_control', "Resolve a single Home Assistant control target for review.\nUse when: You have selected an entity and need a fingerprint for a control action.\nDon't use when: You already have a current fingerprint and want to ask for approval to act. Use the matching turn_on, turn_off, set_brightness, set_temperature, run_scene or run_script tool.\nArguments: Supply connectionRef and control with name and arguments. Include entity_id and action-specific fields. set_temperature requires temperature and unit. set_brightness requires brightness_pct.\nReturns: resource, collection, target, name, action and fingerprint.\nSide effects: Reads Home Assistant inventory and may read the configured thermostat unit.\nFails when: SERVICE_REJECTED if the service rejects a request. A missing token or invalid endpoint, failed connection, or invalid inventory also causes an error. An unsupported or unavailable target or unsuitable thermostat setting also causes an error.\nKeywords: review action, check device, confirm target\nExample requests: \"Check which living room light will turn off.\", \"Show me what will happen if you set the thermostat.\"", {
    control: { oneOf: names.map(name => object({ name: { const: name }, arguments: controlInput(name) }, ['name', 'arguments'])) },
  }, ['control'], async (request, { control }) => (await planControl(request, control.name, control.arguments)).review);
  const controls = names.map(name => tool(name, `${actions[name].label} for one Home Assistant entity.\nUse when: You have reviewed this exact action with review_control and want the host to approve and apply it.\nDon't use when: You still need the fingerprint for the action. Use review_control first. To read the current state, use get_states.\nArguments: Supply connectionRef, the review_control fingerprint and the same arguments. Include entity_id and any required action-specific fields.\nReturns: status accepted with entityId after a successful service call. A changed target or denied approval returns not_applied with reason. A service-call failure returns failed or unknown with entityId.\nSide effects: Requests host approval, checks that the target still matches, and calls the Home Assistant service if approved.\nFails when: SERVICE_REJECTED during the write returns failed. An unconfirmed write returns unknown. Invalid or unavailable targets and planning or connection errors can throw before the write.\nKeywords: control device, home automation, change setting\nExample requests: "Apply the device change I just reviewed.", "Run the home automation action we approved."`, {
    arguments: controlInput(name), fingerprint: string('^[a-f0-9]{64}$'),
  }, ['arguments', 'fingerprint'], (request, input, context) => approveAndApply({
    request, name, input: input.arguments, fingerprint: input.fingerprint,
    approve: effect => approve({ ...context, ...effect }),
  }), false));
  return createMcpToolServer({
    name: manifest.name, version: manifest.version, resolveBaseUrl: () => 'http://localhost',
    tools: [
      readTool('list_areas', "List the rooms configured in Home Assistant.\nUse when: You need a room ID or want to see which rooms are configured.\nDon't use when: You need the devices in a room. Use list_devices.\nArguments: Supply connectionRef and optional offset and limit.\nReturns: items with id and name, and nextOffset or null.\nSide effects: Reads Home Assistant inventory.\nFails when: SERVICE_REJECTED if the service rejects a request. A missing token or invalid endpoint, failed connection, or invalid inventory also causes an error.\nKeywords: rooms, areas, home layout\nExample requests: \"What rooms are set up in my home?\", \"Find the kitchen in Home Assistant.\"", paging, listAreas),
      readTool('list_devices', "List Home Assistant devices and their assigned rooms.\nUse when: You want to find a device or identify its room.\nDon't use when: You need the controls for a device. Use list_entities.\nArguments: Supply connectionRef and optionally area_id, offset and limit.\nReturns: items with id, name, areaId and disabled, and nextOffset or null.\nSide effects: Reads Home Assistant inventory.\nFails when: SERVICE_REJECTED if the service rejects a request. A missing token or invalid endpoint, failed connection, or invalid inventory also causes an error.\nKeywords: devices, appliances, room devices\nExample requests: \"What devices are in the kitchen?\", \"Show me the devices in my home.\"", { ...area, ...paging }, listDevices),
      readTool('list_entities', "Find individual Home Assistant entities.\nUse when: You need an entity ID for a specific device or type of control.\nDon't use when: You need the live value of an entity. Use get_states.\nArguments: Supply connectionRef and optionally area_id, device_id, domain, entity_id, offset and limit.\nReturns: items with id, name, domain, deviceId, areaId and disabled, and nextOffset or null.\nSide effects: Reads Home Assistant inventory.\nFails when: SERVICE_REJECTED if the service rejects a request. A missing token or invalid endpoint, failed connection, or invalid inventory also causes an error.\nKeywords: controls, sensors, device settings\nExample requests: \"Find the controls for the bedroom lights.\", \"Show me the thermostat controls.\"", { ...filters, ...paging }, listEntities),
      readTool('get_states', "Read current states from Home Assistant.\nUse when: You want to know whether a device is on or see a current reading.\nDon't use when: You need to find controls even if they have no state reading. Use list_entities.\nArguments: Supply connectionRef and optionally area_id, device_id, domain, entity_id, state, offset and limit.\nReturns: items include entity details, state, lastChanged, unit and available numeric brightness or temperature attributes. nextOffset is null on the last page.\nSide effects: Reads Home Assistant inventory.\nFails when: SERVICE_REJECTED if the service rejects a request. A missing token or invalid endpoint, failed connection, or invalid inventory also causes an error.\nKeywords: device status, current temperature, lights on\nExample requests: \"Is the porch light on?\", \"How warm is the living room?\"", { ...filters, ...paging, state: string() }, getStates),
      readTool('control_inventory', "List rooms and individual targets for control permissions.\nUse when: You need to identify which rooms or controls can be granted to the assistant.\nDon't use when: You want to review a specific action on a target. Use review_control.\nArguments: Supply connectionRef and optionally offset, which defaults to 0.\nReturns: options with kind, id and label, and nextOffset or null. Resource options include areaName when known. Scene and script options carry warning: may-affect-multiple-devices. Each page holds up to 16 options.\nSide effects: Reads Home Assistant inventory.\nFails when: SERVICE_REJECTED if the service rejects a request. A missing token or invalid endpoint, failed connection, or invalid inventory also causes an error.\nKeywords: permissions, allowed devices, room access\nExample requests: \"Which devices can I let you control?\", \"What rooms can I grant access to?\"", { offset: paging.offset }, controlInventory),
      review, ...controls,
    ],
  });
}
