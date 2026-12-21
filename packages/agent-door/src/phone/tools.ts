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

type RegisterPhoneTool = <T>(
  name: string,
  copy: Pick<McpToolDef, 'purpose' | 'description'>,
  properties: Record<string, object>,
  required: string[],
  action?: (input: T) => PhoneAction,
) => void;

export function phoneTools(session: ReturnType<typeof createPhoneSession>, audit: NonNullable<McpToolDef['observeCall']>) {
  const tools: McpToolDef[] = [];
  function register<T>(name: string, copy: Pick<McpToolDef, 'purpose' | 'description'>, properties: Record<string, object>,
    required: string[], action?: (input: T) => PhoneAction) {
    tools.push({
      name: 'phone.' + name, ...copy, observeCall: audit,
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
  registerDeviceTools(register);
  registerInteractionTools(register);
  registerInspectionTools(register);
  return tools;
}

function registerDeviceTools(register: RegisterPhoneTool) {
  register(
    'list',
    {
      purpose: 'List available phones, simulators and emulators with their state and support status.',
      description: [
        'List available phones, simulators and emulators with their state and support status.',
        'Use when: You need to see which mobile devices or simulators exist, check whether one is booted or supported, or obtain a deviceId before running another phone action.',
        'Don\'t use when: You want to inspect what is on a device screen — use phone.read or phone.screenshot instead. To read device logs, use phone.logs.',
        'Arguments: None. Pass {} or omit input.',
        'Returns: An array of devices, each with id, name, platform (ios or android), kind (simulator, emulator or device), state, supported, and optional reason when unsupported.',
        'Side effects: None — read-only; does not boot or shut down any device.',
        'Fails when: Returns { isError: true, structuredContent: { code, message } } on PhoneError (missing_binary, timeout, command_failed); unexpected backend errors propagate.',
        'Keywords: list phones simulators emulators connected devices mobile devices',
        'Example requests: "What phones or simulators are connected?", "Show me available mobile devices."',
      ].join('\n'),
    },
    {}, [],
  );
  register(
    'open_url',
    {
      purpose: 'Open an exp, exps, http or https URL on a phone or simulator.',
      description: [
        'Open an exp, exps, http or https URL on a phone or simulator.',
        'Use when: You need to launch a web page or Expo deep link on a mobile simulator, emulator or supported Android device.',
        'Don\'t use when: You want to tap an on-screen link or button — use phone.tap instead. To find available device IDs first, use phone.list.',
        'Arguments: url is required and must be a valid exp://, exps://, http:// or https:// URL with a hostname. Optional deviceId selects a specific device from phone.list; when omitted, the session reuses its owned device if it has one, otherwise preferring a running supported device or booting a shutdown simulator or emulator.',
        'Returns: { ok: true } (or backend output) once the URL is opened.',
        'Side effects: May boot a shutdown simulator and opens the URL on the target device, changing the active app or screen.',
        'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes invalid_input ("Use an exp://, exps://, http:// or https:// URL."), unavailable (no matching device, non-ready device or closed session), unsupported (including physical iPhones, which need WebDriverAgent signing), expo_missing, missing_binary, timeout or command_failed.',
        'Keywords: open link on phone launch app url expo link mobile browser',
        'Example requests: "Open this link on the simulator.", "Launch the Expo app URL on the phone."',
      ].join('\n'),
    },
    { url: text }, ['url'],
    ({ url }: { url: string }) => ({ kind: 'open_url', url }),
  );
  register(
    'screenshot',
    {
      purpose: 'Capture the phone or simulator display as a PNG image.',
      description: [
        'Capture the phone or simulator display as a PNG image.',
        'Use when: You need to visually inspect what is currently rendered on the mobile screen.',
        'Don\'t use when: You want structured accessibility labels, roles and element coordinates — use phone.read instead. For device log lines, use phone.logs.',
        'Arguments: Optional deviceId selects a device from phone.list; omit to use the default active or bootable supported device.',
        'Returns: An image content block ({ content: [{ type: "image", mimeType: "image/png", data }] }) with base64-encoded PNG data.',
        'Side effects: Read-only on the screen; may boot a shutdown simulator or emulator if no supported device is currently running.',
        'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes unavailable, unsupported, missing_binary, timeout or command_failed.',
        'Keywords: phone screenshot mobile screen capture view simulator screen snapshot',
        'Example requests: "Take a screenshot of the phone.", "Show me what the simulator screen looks like."',
      ].join('\n'),
    },
    {}, [], () => ({ kind: 'screenshot' }),
  );
}

function registerInteractionTools(register: RegisterPhoneTool) {
  register(
    'tap',
    {
      purpose: 'Tap a target on the phone screen by x and y coordinates or by exact label text.',
      description: [
        'Tap a target on the phone screen by x and y coordinates or by exact label text.',
        'Use when: You want to tap a button, link, input field or screen coordinate on the mobile device.',
        'Don\'t use when: You want to type text into an already-focused field — use phone.type instead. To scroll or swipe across the screen, use phone.swipe. To discover labels and bounds first, use phone.read.',
        'Arguments: Supply either text (exact non-empty label text) OR both x and y (non-negative integers), never both and never neither. Optional deviceId selects a device from phone.list.',
        'Returns: { ok: true } (or backend output) after the tap is sent.',
        'Side effects: Dispatches a touch event on the device (and may boot a shutdown simulator or emulator), which can trigger navigation or app state changes.',
        'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes invalid_input ("Supply either text or both x and y."), label_missing, unavailable, unsupported, missing_binary, timeout or command_failed.',
        'Keywords: tap button click phone press mobile element touch screen',
        'Example requests: "Tap the Sign In button on the phone.", "Press the element at x 200, y 400."',
      ].join('\n'),
    },
    { ...point.properties, text }, [], tap,
  );
  register(
    'type',
    {
      purpose: 'Type text into the currently focused field on the phone or simulator.',
      description: [
        'Type text into the currently focused field on the phone or simulator.',
        'Use when: An input field is already focused on the mobile device and you want to enter text into it.',
        'Don\'t use when: The field is not focused yet — use phone.tap first. To open a URL directly, use phone.open_url.',
        'Arguments: text is a required non-empty string to type. Optional deviceId selects a device from phone.list.',
        'Returns: { ok: true } (or backend output) once the text is typed.',
        'Side effects: Sends text input to the focused app control on the device (and may boot a shutdown simulator or emulator).',
        'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes unavailable, unsupported, missing_binary, timeout or command_failed.',
        'Keywords: type on phone enter text mobile fill input simulator keyboard',
        'Example requests: "Type hello@example.com into the email field on the phone.", "Enter the search query on the simulator."',
      ].join('\n'),
    },
    { text }, ['text'],
    ({ text }: { text: string }) => ({ kind: 'type', text }),
  );
  register(
    'swipe',
    {
      purpose: 'Swipe between two screen positions on the phone or simulator.',
      description: [
        'Swipe between two screen positions on the phone or simulator.',
        'Use when: You want to scroll a mobile list, dismiss a sheet, or perform a drag gesture between two coordinates.',
        'Don\'t use when: You want a single tap on a control — use phone.tap instead.',
        'Arguments: from and to are required { x, y } points with non-negative integer coordinates. Optional durationMs (integer >= 1, default 300) sets swipe duration in milliseconds. Optional deviceId selects a device from phone.list.',
        'Returns: { ok: true } (or backend output) after the swipe completes.',
        'Side effects: Sends a touch-drag gesture to the device (and may boot a shutdown simulator or emulator), scrolling or changing the UI.',
        'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes unavailable, unsupported, missing_binary, timeout or command_failed.',
        'Keywords: swipe screen scroll phone drag gesture mobile scroll',
        'Example requests: "Scroll down on the phone screen.", "Swipe left to dismiss that card."',
      ].join('\n'),
    },
    { from: point, to: point,
      durationMs: { type: 'integer', minimum: 1 } }, ['from', 'to'],
    ({ from, to, durationMs = 300 }: { from: Point; to: Point; durationMs?: number }) =>
      ({ kind: 'swipe', from, to, durationMs }),
  );
}

function registerInspectionTools(register: RegisterPhoneTool) {
  register(
    'read',
    {
      purpose: 'Read labels, roles and bounds of visible phone elements in display hierarchy order.',
      description: [
        'Read labels, roles and bounds of visible phone elements in display hierarchy order.',
        'Use when: You need the text labels, accessibility roles or screen coordinates of controls on the phone before tapping or verifying screen text.',
        'Don\'t use when: You need a visual screenshot — use phone.screenshot instead. To check console or system logs, use phone.logs.',
        'Arguments: Optional deviceId selects a device from phone.list; omit to use the default active or bootable supported device.',
        'Returns: An array of elements, each with label, role and bounds ({ x, y, width, height }).',
        'Side effects: Read-only on screen content; may boot a shutdown simulator or emulator if no supported device is currently running.',
        'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes unavailable, unsupported, missing_binary, timeout or command_failed.',
        'Keywords: read phone screen mobile accessibility tree screen elements ui hierarchy',
        'Example requests: "What buttons and labels are on the phone screen?", "Read the text currently displayed on the simulator."',
      ].join('\n'),
    },
    {}, [], () => ({ kind: 'read' }),
  );
  register(
    'logs',
    {
      purpose: 'Read recent device logs from the phone or simulator, optionally since a Unix timestamp in milliseconds.',
      description: [
        'Read recent device logs from the phone or simulator, optionally since a Unix timestamp in milliseconds.',
        'Use when: You need to inspect recent mobile app or system log output for errors or debugging.',
        'Don\'t use when: You want visible screen text or elements — use phone.read instead; for visual output, use phone.screenshot.',
        'Arguments: Optional lines (integer 1–2000, default 200) caps the number of log lines; optional sinceMs (non-negative Unix epoch milliseconds) filters recent Android log lines and sets the lookback window on iOS (capped at one hour); optional deviceId selects a device from phone.list.',
        'Returns: An array of log line strings.',
        'Side effects: Read-only on logs; may boot a shutdown simulator or emulator if no supported device is currently running.',
        'Fails when: Returns { isError: true, structuredContent: { code, message } } for PhoneError codes unavailable, unsupported, missing_binary, timeout or command_failed.',
        'Keywords: phone logs simulator console mobile crash logs device output',
        'Example requests: "Show me the last 100 log lines from the simulator.", "Check the phone logs for errors since I tapped submit."',
      ].join('\n'),
    },
    { lines: { type: 'integer', minimum: 1, maximum: 2000, default: 200 }, sinceMs: coordinate }, [],
    ({ lines = 200, sinceMs }: { lines?: number; sinceMs?: number }) =>
      ({ kind: 'logs', lines, ...(sinceMs === undefined ? {} : { sinceMs }) }),
  );
}
