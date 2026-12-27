import { z } from 'zod';

const id = z.string().min(1).max(128);
const target = z.strictObject({ app: id, window: id });
const element = target.extend({ element: id.describe('Element handle from the latest accessibility snapshot for this window.') });
const point = z.strictObject({ x: z.number().int().min(0).max(16000), y: z.number().int().min(0).max(16000) });

export const computerTools = {
  capabilities: { description: 'Describe the selected provider and its available desktop operations.', input: z.strictObject({}), read: true },
  list_apps: { description: 'List the desktop apps granted by the user for the current control session.', input: z.strictObject({}), read: true },
  list_windows: { description: 'List open windows in one granted desktop app.', input: z.strictObject({ app: id }), read: true },
  snapshot: { description: 'Read the window accessibility tree. Use its element handles for input.', input: target, read: true },
  screenshot: { description: 'Capture a granted window as an image. Prefer the accessibility snapshot.', input: target, read: true },
  focus_app: { description: 'Bring a granted window to the foreground.', input: target, read: false },
  click: { description: 'Click a button, checkbox, menu item, text field, row, cell, radio button, tab or list item in a granted native window. Controls that delete, spend money, send or publish are refused, as are unnamed buttons and menu items and anything in a browser or web content.', input: element, read: false },
  double_click: { description: 'Double-click an eligible text field in a granted window.', input: element, read: false },
  type: { description: 'Insert single-line draft text into an eligible non-password field.', input: element.extend({
    text: z.string().min(1).max(2000).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u),
  }), read: false },
  key: { description: 'Send an unmodified navigation key to an eligible text field.', input: element.extend({
    key: z.enum(['left', 'right', 'up', 'down', 'home', 'end', 'pageup', 'pagedown']),
  }), read: false },
  scroll: { description: 'Scroll an eligible accessibility container in a granted window.', input: element.extend({
    direction: z.enum(['up', 'down', 'left', 'right']), amount: z.number().int().min(1).max(10),
  }), read: false },
  drag: { description: 'Propose a drag with window-local coordinates for the user to perform.', input: target.extend({ from: point, to: point }), read: false },
  wait_for: { description: 'Wait for an accessibility label in a granted window.', input: target.extend({
    label: z.string().min(1).max(120), timeoutMs: z.number().int().min(250).max(8000),
  }), read: true },
  read_clipboard: { description: 'Request one-time permission to read the system clipboard as plain text.', input: target, read: true },
  propose_handoff: { description: 'Stop control and ask the user to finish the protected or unsupported step manually.', input: target.extend({
    reason: z.enum(['submit', 'pay', 'send', 'sign-in', 'password', 'delete', 'system settings', 'CAPTCHA', 'unrecognized control']),
  }), read: false },
} as const;
export type ComputerTool = keyof typeof computerTools;
export const computerCommandId = (operation: ComputerTool) => 'computer.' + operation;
export function isComputerTool(value: string): value is ComputerTool {
  return Object.hasOwn(computerTools, value);
}
export const computerToolEntries = Object.entries(computerTools) as [ComputerTool, typeof computerTools[ComputerTool]][];
type ComputerToolsTable = Readonly<Record<ComputerTool, {
  description: string;
  input: z.ZodType;
  read: boolean;
}>>;

/** A host table supplies descriptions. The built-in table defines operations, validation and read-only hints. */
export const computerMcpTools = (tools: ComputerToolsTable = computerTools) => computerToolEntries.map(([operation, tool]) => ({
  name: 'computer_' + operation, description: tools[operation].description, inputSchema: z.toJSONSchema(tool.input),
  annotations: { readOnlyHint: tool.read },
}));
