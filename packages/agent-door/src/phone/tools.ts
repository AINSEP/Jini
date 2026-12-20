import type { McpToolDef } from '@jini-ai/mcp';
import { PhoneError, type PhoneAction, type Point } from './port.js';
import type { createPhoneSession } from './session.js';

const text = { type: 'string', minLength: 1 };
const coordinate = { type: 'integer', minimum: 0 };
const point = { type: 'object', properties: { x: coordinate, y: coordinate },
  required: ['x', 'y'], additionalProperties: false };

function tap({ text, x, y }: { text?: string; x?: number; y?: number }): PhoneAction {
  if (text !== undefined && x === undefined && y === undefined) return { kind: 'tap', target: text };
  if (text === undefined && x !== undefined && y !== undefined) return { kind: 'tap', target: { x, y } };
  throw new PhoneError('invalid_input', 'Supply either text or both x and y.');
}

export function phoneTools(session: ReturnType<typeof createPhoneSession>, audit: NonNullable<McpToolDef['observeCall']>) {
  const tools: McpToolDef[] = [];
  function register<T>(name: string, description: string, properties: Record<string, object>,
    required: string[], action?: (input: T) => PhoneAction) {
    tools.push({
      name: 'phone.' + name, description, observeCall: audit,
      inputSchema: { type: 'object', properties: action ? { deviceId: text, ...properties } : {},
        required, additionalProperties: false },
      async handler({ args }) {
        try {
          if (!action) return await session.list();
          const output = await session.run(action(args as T), args.deviceId as string | undefined);
          if (output instanceof Uint8Array) {
            return { content: [{ type: 'image', mimeType: 'image/png', data: Buffer.from(output).toString('base64') }] };
          }
          return output ?? { ok: true };
        } catch (error) {
          if (!(error instanceof PhoneError)) throw error;
          return { isError: true, structuredContent: { code: error.code, message: error.message },
            content: [{ type: 'text', text: error.message }] };
        }
      },
    });
  }
  register(
    'list',
    'List available phones, simulators and emulators with their state and support status.\n' +
    'Use when: You need to see which mobile devices or simulators exist, check whether one is booted or supported, or obtain a deviceId before running another phone action.\n' +
    'Don\'t use when: You want to inspect what is on a device screen — use phone.read or phone.screenshot instead. To read device logs, use phone.logs.\n' +
    'Arguments: None. Pass {} or omit input.\n' +
    'Returns: An array of devices, each with id, name, platform (ios or android), kind (simulator, emulator or device), state, supported, and optional reason when unsupported.\n' +
    'Side effects: None — read-only; does not boot or shut down any device.\n' +
    'Fails when: Returns { isError: true, structuredContent: { code, message } } on PhoneError (missing_binary, timeout, command_failed); unexpected backend errors propagate.\n' +
    'Keywords: list phones, simulators, emulators, connected devices, mobile devices\n' +
    'Example requests: "What phones or simulators are connected?", "Show me available mobile devices."',
    {}, [],
  );
  register(
    'open_url',
    'Open an exp, exps, http or https URL on a phone or simulator.\n' +
    'Use when: You need to launch a web page or Expo deep link on a mobile simulator, emulator or supported Android device.\n' +
    'Don\'t use when: You want to tap an on-screen link or button — use phone.tap instead. To find available device IDs first, use phone.list.\n' +
    'Arguments: url is required and must be a valid exp://, exps://, http:// or https:// URL with a hostname. Optional deviceId selects a specific device from phone.list; when omitted, the session reuses its owned device if it has one, otherwise preferring a running supported device or booting a shutdown simulator or emulator.\n' +
    'Returns: { ok: true } (or backend output) once the URL is opened.\n' +
    'Side effects: May boot a shutdown simulator and opens the URL on the target device, changing the active app or screen.\n' +
    'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes invalid_input ("Use an exp://, exps://, http:// or https:// URL."), unavailable (no matching device, non-ready device or closed session), unsupported (including physical iPhones, which need WebDriverAgent signing), expo_missing, missing_binary, timeout or command_failed.\n' +
    'Keywords: open link on phone, launch app url, expo link, mobile browser\n' +
    'Example requests: "Open this link on the simulator.", "Launch the Expo app URL on the phone."',
    { url: text }, ['url'],
    ({ url }: { url: string }) => ({ kind: 'open_url', url }),
  );
  register(
    'screenshot',
    'Capture the phone or simulator display as a PNG image.\n' +
    'Use when: You need to visually inspect what is currently rendered on the mobile screen.\n' +
    'Don\'t use when: You want structured accessibility labels, roles and element coordinates — use phone.read instead. For device log lines, use phone.logs.\n' +
    'Arguments: Optional deviceId selects a device from phone.list; omit to use the default active or bootable supported device.\n' +
    'Returns: An image content block ({ content: [{ type: "image", mimeType: "image/png", data }] }) with base64-encoded PNG data.\n' +
    'Side effects: Read-only on the screen; may boot a shutdown simulator or emulator if no supported device is currently running.\n' +
    'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes unavailable, unsupported, missing_binary, timeout or command_failed.\n' +
    'Keywords: phone screenshot, mobile screen capture, view simulator screen, snapshot\n' +
    'Example requests: "Take a screenshot of the phone.", "Show me what the simulator screen looks like."',
    {}, [], () => ({ kind: 'screenshot' }),
  );
  register(
    'tap',
    'Tap a target on the phone screen by x and y coordinates or by exact label text.\n' +
    'Use when: You want to tap a button, link, input field or screen coordinate on the mobile device.\n' +
    'Don\'t use when: You want to type text into an already-focused field — use phone.type instead. To scroll or swipe across the screen, use phone.swipe. To discover labels and bounds first, use phone.read.\n' +
    'Arguments: Supply either text (exact non-empty label text) OR both x and y (non-negative integers), never both and never neither. Optional deviceId selects a device from phone.list.\n' +
    'Returns: { ok: true } (or backend output) after the tap is sent.\n' +
    'Side effects: Dispatches a touch event on the device (and may boot a shutdown simulator or emulator), which can trigger navigation or app state changes.\n' +
    'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes invalid_input ("Supply either text or both x and y."), label_missing, unavailable, unsupported, missing_binary, timeout or command_failed.\n' +
    'Keywords: tap button, click phone, press mobile element, touch screen\n' +
    'Example requests: "Tap the Sign In button on the phone.", "Press the element at x 200, y 400."',
    { ...point.properties, text }, [], tap,
  );
  register(
    'type',
    'Type text into the currently focused field on the phone or simulator.\n' +
    'Use when: An input field is already focused on the mobile device and you want to enter text into it.\n' +
    'Don\'t use when: The field is not focused yet — use phone.tap first. To open a URL directly, use phone.open_url.\n' +
    'Arguments: text is a required non-empty string to type. Optional deviceId selects a device from phone.list.\n' +
    'Returns: { ok: true } (or backend output) once the text is typed.\n' +
    'Side effects: Sends text input to the focused app control on the device (and may boot a shutdown simulator or emulator).\n' +
    'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes unavailable, unsupported, missing_binary, timeout or command_failed.\n' +
    'Keywords: type on phone, enter text mobile, fill input simulator, keyboard\n' +
    'Example requests: "Type hello@example.com into the email field on the phone.", "Enter the search query on the simulator."',
    { text }, ['text'],
    ({ text }: { text: string }) => ({ kind: 'type', text }),
  );
  register(
    'swipe',
    'Swipe between two screen positions on the phone or simulator.\n' +
    'Use when: You want to scroll a mobile list, dismiss a sheet, or perform a drag gesture between two coordinates.\n' +
    'Don\'t use when: You want a single tap on a control — use phone.tap instead.\n' +
    'Arguments: from and to are required { x, y } points with non-negative integer coordinates. Optional durationMs (integer >= 1, default 300) sets swipe duration in milliseconds. Optional deviceId selects a device from phone.list.\n' +
    'Returns: { ok: true } (or backend output) after the swipe completes.\n' +
    'Side effects: Sends a touch-drag gesture to the device (and may boot a shutdown simulator or emulator), scrolling or changing the UI.\n' +
    'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes unavailable, unsupported, missing_binary, timeout or command_failed.\n' +
    'Keywords: swipe screen, scroll phone, drag gesture, mobile scroll\n' +
    'Example requests: "Scroll down on the phone screen.", "Swipe left to dismiss that card."',
    { from: point, to: point,
      durationMs: { type: 'integer', minimum: 1 } }, ['from', 'to'],
    ({ from, to, durationMs = 300 }: { from: Point; to: Point; durationMs?: number }) =>
      ({ kind: 'swipe', from, to, durationMs }),
  );
  register(
    'read',
    'Read labels, roles and bounds of visible phone elements in display hierarchy order.\n' +
    'Use when: You need the text labels, accessibility roles or screen coordinates of controls on the phone before tapping or verifying screen text.\n' +
    'Don\'t use when: You need a visual screenshot — use phone.screenshot instead. To check console or system logs, use phone.logs.\n' +
    'Arguments: Optional deviceId selects a device from phone.list; omit to use the default active or bootable supported device.\n' +
    'Returns: An array of elements, each with label, role and bounds ({ x, y, width, height }).\n' +
    'Side effects: Read-only on screen content; may boot a shutdown simulator or emulator if no supported device is currently running.\n' +
    'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes unavailable, unsupported, missing_binary, timeout or command_failed.\n' +
    'Keywords: read phone screen, mobile accessibility tree, screen elements, ui hierarchy\n' +
    'Example requests: "What buttons and labels are on the phone screen?", "Read the text currently displayed on the simulator."',
    {}, [], () => ({ kind: 'read' }),
  );
  register(
    'logs',
    'Read recent device logs from the phone or simulator, optionally since a Unix timestamp in milliseconds.\n' +
    'Use when: You need to inspect recent mobile app or system log output for errors or debugging.\n' +
    'Don\'t use when: You want visible screen text or elements — use phone.read instead; for visual output, use phone.screenshot.\n' +
    'Arguments: Optional lines (integer 1–2000, default 200) caps the number of log lines; optional sinceMs (non-negative Unix epoch milliseconds) filters recent Android log lines and sets the lookback window on iOS (capped at one hour); optional deviceId selects a device from phone.list.\n' +
    'Returns: An array of log line strings.\n' +
    'Side effects: Read-only on logs; may boot a shutdown simulator or emulator if no supported device is currently running.\n' +
    'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes unavailable, unsupported, missing_binary, timeout or command_failed.\n' +
    'Keywords: phone logs, simulator console, mobile crash logs, device output\n' +
    'Example requests: "Show me the last 100 log lines from the simulator.", "Check the phone logs for errors since I tapped submit."',
    { lines: { type: 'integer', minimum: 1, maximum: 2000, default: 200 }, sinceMs: coordinate }, [],
    ({ lines = 200, sinceMs }: { lines?: number; sinceMs?: number }) =>
      ({ kind: 'logs', lines, ...(sinceMs === undefined ? {} : { sinceMs }) }),
  );
  return tools;
}
