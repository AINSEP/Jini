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
  register('list', 'List devices, availability and support.', {}, []);
  register('open_url', 'Open an exp, exps, http or https URL.', { url: text }, ['url'],
    ({ url }: { url: string }) => ({ kind: 'open_url', url }));
  register('screenshot', 'Capture the display as PNG.', {}, [], () => ({ kind: 'screenshot' }));
  register('tap', 'Tap by x and y or exact label text.', { ...point.properties, text }, [], tap);
  register('type', 'Type into the focused field.', { text }, ['text'],
    ({ text }: { text: string }) => ({ kind: 'type', text }));
  register('swipe', 'Swipe between two screen positions.', { from: point, to: point,
    durationMs: { type: 'integer', minimum: 1 } }, ['from', 'to'],
    ({ from, to, durationMs = 300 }: { from: Point; to: Point; durationMs?: number }) =>
      ({ kind: 'swipe', from, to, durationMs }));
  register('read', 'Read labels, roles and bounds in display hierarchy order.', {}, [], () => ({ kind: 'read' }));
  register('logs', 'Recent logs, optionally since a Unix timestamp in milliseconds.',
    { lines: { type: 'integer', minimum: 1, maximum: 2000, default: 200 }, sinceMs: coordinate }, [],
    ({ lines = 200, sinceMs }: { lines?: number; sinceMs?: number }) =>
      ({ kind: 'logs', lines, ...(sinceMs === undefined ? {} : { sinceMs }) }));
  return tools;
}
