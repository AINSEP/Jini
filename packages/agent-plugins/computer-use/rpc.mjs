import manifest from './plugin.json' with { type: 'json' };

export { createComputerUseRunMcpServer } from './run-surface.mjs';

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
  const inputs = nativeInputs.map(([name, command, fields, prepare]) => tool(name,
    `Apply ${name.replaceAll('_', ' ')} to a visible, enabled, unprotected desktop element after operator approval.\n` +
    `Use when: You have an element id from snapshot in an authorized window and need to perform ${name.replaceAll('_', ' ')} on it.\n` +
    `Don't use when: You do not yet have the element id — use snapshot first. To drag between coordinates, use drag instead; to bring the window forward, use focus_app; to sign into a website, use request_website_login.\n` +
    `Arguments: app (64-char hex app id from list_apps), window (numeric window id from list_windows) and element (element id from snapshot, up to 128 chars) are required. Depending on the action, also pass text (up to 4000 chars for type_text), key (up to 64 chars for press_key), or direction (up/down/left/right) and amount (1-20) for scroll.\n` +
    `Returns: { status: "accepted" } when the driver accepts the input command.\n` +
    `Side effects: Requests operator approval and sends a desktop ${name.replaceAll('_', ' ')} input to the target window in background mode, which can change desktop application state. Refuses disabled or protected/credential fields.\n` +
    `Fails when: Throws if authorization fails, the target element is missing, disabled or protected ("Choose an enabled, unprotected element in the authorized window."), approval is denied ("The desktop operation was not approved."), or the element's label or role changes between approval and execution ("The desktop element changed after approval.").\n` +
    `Keywords: desktop ${name.replaceAll('_', ' ')}, interact window element, computer use input\n` +
    `Example requests: "Perform ${name.replaceAll('_', ' ')} on that button in the app window.", "Use ${name.replaceAll('_', ' ')} on the selected desktop control."`,
    { ...targetFields, element: handle, ...fields }, async (args, target, ctx) => {
      const row = await checkedElement(driver, target, args.element, ctx.signal);
      await permit(approve, { name, target, element: row.label, ctx });
      const current = await checkedElement(driver, target, args.element, ctx.signal);
      if (current.label !== row.label || current.role !== row.role) throw new Error('The desktop element changed after approval.');
      return driver.desktopInput(command, target, { element_token: args.element, ...prepare(args) }, ctx.signal);
    }));
  const readonly = { readOnlyHint: true };
  const tools = [
    tool('list_apps',
      'List running desktop applications.\n' +
      'Use when: You need to see which desktop applications are running and obtain an app identifier before listing windows or interacting with an app.\n' +
      'Don\'t use when: You already have an app id and want its windows — use list_windows instead. To inspect elements inside a window, use snapshot.\n' +
      'Arguments: None. Pass {} or omit input.\n' +
      'Returns: An array of { id, name } entries for visible-to-the-driver running apps, with 64-character hexadecimal IDs.\n' +
      'Side effects: None — read-only.\n' +
      'Fails when: Authorization fails or the desktop driver rejects the request.\n' +
      'Keywords: running apps, desktop applications, open programs, find app\n' +
      'Example requests: "What apps are currently open on my computer?", "List the running desktop applications."',
      {}, (_args, _target, ctx) => driver.listApps(ctx.signal), readonly),
    tool('list_windows',
      'List visible windows in an authorized desktop application.\n' +
      'Use when: You have an app id from list_apps and need a window id before reading a snapshot, taking a screenshot or sending desktop input.\n' +
      'Don\'t use when: You do not have the app id yet — use list_apps first. To inspect UI elements inside a known window, use snapshot instead.\n' +
      'Arguments: app is required (64-char lowercase hex app id from list_apps).\n' +
      'Returns: An array of { id, title } entries for visible windows in the app. Each id is a numeric string.\n' +
      'Side effects: None — read-only.\n' +
      'Fails when: Authorization or input validation fails, the authorized application is unavailable, the driver returns an invalid inventory, or the driver refuses the operation.\n' +
      'Keywords: app windows, open windows, find window id, desktop windows\n' +
      'Example requests: "What windows does this app have open?", "Find the main window for this application."',
      { app },
      (args, _target, ctx) => driver.listWindows(args.app, ctx.signal), readonly),
    tool('snapshot',
      'Read accessibility data for an authorized desktop window.\n' +
      'Use when: You need the list of UI elements, labels, roles, enabled/protected flags and element IDs in a window before clicking, typing, pressing keys or scrolling.\n' +
      'Don\'t use when: You need pixels of the window — use screenshot instead. To wait for a label to appear, use wait_for.\n' +
      'Arguments: app (64-char hex app id from list_apps) and window (numeric window id from list_windows) are required.\n' +
      'Returns: { title, elements, complete }. Elements include id, label, role, enabled and protected. Protected values are omitted.\n' +
      'Side effects: None — read-only.\n' +
      'Fails when: Authorization fails, app or window fails schema validation, or the desktop driver cannot read the window.\n' +
      'Keywords: window accessibility, inspect desktop ui, find buttons, window elements\n' +
      'Example requests: "What buttons and text fields are in this window?", "Read the controls inside that desktop app."',
      targetFields,
      (_args, target, ctx) => driver.snapshot(target, ctx.signal), readonly),
    tool('screenshot',
      'Capture a screenshot of an authorized desktop window.\n' +
      'Use when: You need to visually inspect the rendered appearance of a desktop window.\n' +
      'Don\'t use when: You need element IDs or accessibility labels — use snapshot instead.\n' +
      'Arguments: app (64-char hex app id) and window (numeric window id) are required. Optional maxDimension (integer 128–2048, default 1024) caps the captured image dimension.\n' +
      'Returns: Image content containing a PNG or JPEG screenshot of the authorized window.\n' +
      'Side effects: None — read-only.\n' +
      'Fails when: Authorization fails, arguments fail schema validation, or the desktop driver cannot capture the window.\n' +
      'Keywords: window screenshot, capture desktop, view app screen, desktop image\n' +
      'Example requests: "Take a screenshot of that app window.", "Show me what the desktop window looks like."',
      { ...targetFields, maxDimension: integer(128, 2048) },
      (args, target, ctx) => driver.screenshot(target, args.maxDimension ?? 1024, ctx.signal), { ...readonly, optional: ['maxDimension'] }),
    tool('wait_for',
      'Wait for an accessibility label to appear in an authorized desktop window.\n' +
      'Use when: You need to pause until a specific UI label appears in a desktop window before reading or interacting with it.\n' +
      'Don\'t use when: You want to inspect what is in the window right now — use snapshot instead.\n' +
      'Arguments: app (64-char hex app id), window (numeric window id), label (non-empty string up to 220 chars) and timeoutMs (integer 1–12000 ms) are required.\n' +
      'Returns: The accessibility snapshot from the first match. Labels are matched by case-insensitive substring.\n' +
      'Side effects: None — read-only; waits for window state changes.\n' +
      'Fails when: Authorization fails, arguments fail schema validation, or the call is aborted or throws Timed out waiting for the accessibility label.\n' +
      'Keywords: wait for desktop label, wait for window, pause until text appears\n' +
      'Example requests: "Wait until Export Complete appears in the window.", "Wait for the Save dialog to show up."',
      { ...targetFields, label: text(220), timeoutMs: integer(1, 12000) },
      (args, target, ctx) => driver.wait(target, args, ctx.signal), readonly),
    tool('focus_app',
      'Bring an authorized desktop window forward after operator approval.\n' +
      'Use when: You need to activate and bring a specific desktop application window to the front.\n' +
      'Don\'t use when: You want to click a specific control inside the window — use click instead. To find windows first, use list_windows.\n' +
      'Arguments: app (64-char hex app id) and window (numeric window id) are required.\n' +
      'Returns: { status: "accepted" } when the driver accepts the focus request.\n' +
      'Side effects: Requests operator approval and changes desktop window focus by raising the target window.\n' +
      'Fails when: Authorization fails, approval is denied ("The desktop operation was not approved."), or the driver cannot focus the window.\n' +
      'Keywords: focus window, bring app to front, switch desktop app, activate window\n' +
      'Example requests: "Bring that desktop window to the front.", "Focus the browser window."',
      targetFields, async (_args, target, ctx) => {
      await permit(approve, { name: 'focus_app', target, ctx });
      return driver.focus(target, ctx.signal);
    }),
    tool('drag',
      'Drag between two coordinates within an authorized desktop window after operator approval.\n' +
      'Use when: You need to drag an item, slider or selection from one point to another inside a desktop window.\n' +
      'Don\'t use when: You only need a single or double click on a control — use click or double_click instead. To scroll, use scroll.\n' +
      'Arguments: app (64-char hex app id), window (numeric window id), from ({ x, y }, integers 0–16384) and to ({ x, y }, integers 0–16384) are required.\n' +
      'Returns: { status: "accepted" } when the driver accepts the drag.\n' +
      'Side effects: Requests operator approval and performs a live pointer drag in the target window, which can move or alter application content.\n' +
      'Fails when: Authorization fails, coordinates fail validation, approval is denied ("The desktop operation was not approved."), or the driver throws.\n' +
      'Keywords: drag desktop, move item in window, pointer drag, drag and drop\n' +
      'Example requests: "Drag that item from the left panel to the right panel.", "Move the slider across in the app window."',
      { ...targetFields, from: point, to: point },
      async ({ from, to }, target, ctx) => {
        await permit(approve, { name: 'drag', target, from, to, ctx });
        return driver.desktopInput('drag', target, { from_x: from.x, from_y: from.y, to_x: to.x, to_y: to.y }, ctx.signal);
      }),
    tool('read_clipboard',
      'Read the current desktop clipboard contents after operator approval.\n' +
      'Use when: The user wants you to inspect text or data they copied to the desktop clipboard.\n' +
      'Don\'t use when: You want text visible inside a desktop window — use snapshot instead.\n' +
      'Arguments: None. Pass {} or omit input.\n' +
      'Returns: { text } with up to 4,000 characters of clipboard text.\n' +
      'Side effects: Prompts for operator approval; reading the clipboard does not modify clipboard contents.\n' +
      'Fails when: Authorization fails, approval is denied ("The desktop operation was not approved."), or the driver cannot read the clipboard.\n' +
      'Keywords: read clipboard, paste contents, copied text, desktop clipboard\n' +
      'Example requests: "Read what I just copied to my clipboard.", "Check what is on my clipboard right now."',
      {}, async (_args, _target, ctx) => {
      await permit(approve, { name: 'read_clipboard', ctx });
      return driver.readClipboard(ctx.signal);
    }),
    ...inputs,
  ];
  // Login is delegated to a user-visible host flow. Credentials are never part of the tool schema or reply.
  if (login) tools.push(tool('request_website_login',
    'Ask the operator to sign in to the current website through a user-visible host flow.\n' +
    'Use when: A website in an authorized window requires authentication and you need the human operator to enter their own credentials.\n' +
    'Don\'t use when: You want to type non-sensitive text into a regular input field — use type_text instead. Never ask for or pass passwords into tools.\n' +
    'Arguments: app (64-char hex app id) and window (numeric window id) are required.\n' +
    'Returns: { status: "completed" } when the operator completes login, or { status: "pending" } otherwise. Credentials are never returned.\n' +
    'Side effects: Prompts for operator approval and opens the host\'s user-visible sign-in handoff for the target window.\n' +
    'Fails when: Authorization fails, approval is denied ("The desktop operation was not approved."), or the host login handler throws.\n' +
    'Keywords: website sign in, login handoff, authenticate site, operator login\n' +
    'Example requests: "Ask me to log into this website.", "Let me sign in to the site before you continue."',
    targetFields,
    async (_args, target, ctx) => {
      await permit(approve, { name: 'request_website_login', target, ctx });
      const result = await login({ target, ctx });
      return { status: result === true ? 'completed' : 'pending' };
    }));
  return createMcpToolServer({ name: manifest.name, version: manifest.version, resolveBaseUrl: () => 'http://localhost', tools });
}
