import manifest from './plugin.json' with { type: 'json' };

const text = maxLength => ({ type: 'string', minLength: 1, maxLength });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const handle = text(128);
const app = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const window = { type: 'string', pattern: '^[1-9][0-9]{0,19}$' };
const point = { type: 'object', additionalProperties: false, properties: { x: integer(0, 16384), y: integer(0, 16384) }, required: ['x', 'y'] };
const targetFields = { app, window };

const nativeInputs = [
  ['click', 'click', {}, () => ({})],
  ['double_click', 'double_click', {}, () => ({})],
  ['type_text', 'type_text', { text: text(4000) }, ({ text }) => ({ text })],
  ['press_key', 'press_key', { key: text(64) }, ({ key }) => ({ key })],
  ['scroll', 'scroll', { direction: { enum: ['up', 'down', 'left', 'right'] }, amount: integer(1, 20) },
    ({ direction, amount }) => ({ direction, amount })],
];

async function permit(approve, details) {
  if (await approve(details) !== true) throw new Error('The desktop operation was not approved.');
}

async function checkedElement(driver, target, id, signal) {
  const { elements } = await driver.snapshot(target, signal);
  const row = elements.find(element => element.id === id);
  // General-purpose input cannot target credential or protected fields.
  if (!row?.enabled || row.protected) throw new Error('Choose an enabled, unprotected element in the authorized window.');
  return row;
}

export function createComputerUseMcpServer({ createMcpToolServer, driver, authorize, approve, login }) {
  const tool = (name, description, properties, handler, { readOnlyHint = false, optional = [] } = {}) => ({
    name, description, annotations: { readOnlyHint, openWorldHint: true },
    inputSchema: {
      type: 'object', properties, additionalProperties: false,
      required: Object.keys(properties).filter(key => !optional.includes(key)),
    },
    handler: async ({ args, ctx }) => {
      const target = { app: args.app, window: args.window };
      await authorize({ name, target, ctx });
      return handler(args, target, ctx);
    },
  });
  const inputs = nativeInputs.map(([name, command, fields, prepare]) => tool(name, `Apply ${name.replaceAll('_', ' ')} to a visible desktop element.`,
    { ...targetFields, element: handle, ...fields }, async (args, target, ctx) => {
      const row = await checkedElement(driver, target, args.element, ctx.signal);
      await permit(approve, { name, target, element: row.label, ctx });
      const current = await checkedElement(driver, target, args.element, ctx.signal);
      if (current.label !== row.label || current.role !== row.role) throw new Error('The desktop element changed after approval.');
      return driver.desktopInput(command, target, { element_token: args.element, ...prepare(args) }, ctx.signal);
    }));
  const readonly = { readOnlyHint: true };
  const tools = [
    tool('list_apps', 'List running desktop applications.', {}, (_args, _target, ctx) => driver.listApps(ctx.signal), readonly),
    tool('list_windows', 'List visible windows in the authorized application.', { app },
      (args, _target, ctx) => driver.listWindows(args.app, ctx.signal), readonly),
    tool('snapshot', 'Read accessibility data for the authorized window.', targetFields,
      (_args, target, ctx) => driver.snapshot(target, ctx.signal), readonly),
    tool('screenshot', 'Capture the authorized window.', { ...targetFields, maxDimension: integer(128, 2048) },
      (args, target, ctx) => driver.screenshot(target, args.maxDimension ?? 1024, ctx.signal), { ...readonly, optional: ['maxDimension'] }),
    tool('wait_for', 'Wait for an accessibility label in the authorized window.',
      { ...targetFields, label: text(220), timeoutMs: integer(1, 12000) },
      (args, target, ctx) => driver.wait(target, args, ctx.signal), readonly),
    tool('focus_app', 'Bring the authorized window forward after approval.', targetFields, async (_args, target, ctx) => {
      await permit(approve, { name: 'focus_app', target, ctx });
      return driver.focus(target, ctx.signal);
    }),
    tool('drag', 'Drag within the authorized window after approval.', { ...targetFields, from: point, to: point },
      async ({ from, to }, target, ctx) => {
        await permit(approve, { name: 'drag', target, from, to, ctx });
        return driver.desktopInput('drag', target, { from_x: from.x, from_y: from.y, to_x: to.x, to_y: to.y }, ctx.signal);
      }),
    tool('read_clipboard', 'Read the desktop clipboard after approval.', {}, async (_args, _target, ctx) => {
      await permit(approve, { name: 'read_clipboard', ctx });
      return driver.readClipboard(ctx.signal);
    }),
    ...inputs,
  ];
  // Login is delegated to a user-visible host flow. Credentials are never part of the tool schema or reply.
  if (login) tools.push(tool('request_website_login', 'Ask the operator to sign in to the current website.', targetFields,
    async (_args, target, ctx) => {
      await permit(approve, { name: 'request_website_login', target, ctx });
      const result = await login({ target, ctx });
      return { status: result === true ? 'completed' : 'pending' };
    }));
  return createMcpToolServer({ name: manifest.name, version: manifest.version, resolveBaseUrl: () => 'http://localhost', tools });
}
