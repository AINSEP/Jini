export interface ExternalDriverToolCall {
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
}

export type ExternalDriverReply =
  | { readonly text: string }
  | { readonly toolCalls: readonly ExternalDriverToolCall[] };

const messages = {
  timeout: 'The external driver did not reply before the turn deadline.',
  'bad-token': 'The external driver token was refused.',
  'malformed-reply': 'The reply must contain nonempty text or nonempty tool calls with object inputs.',
  'turn-not-found': 'The external driver turn is no longer pending.',
  'request-refused': 'The external driver request was refused.',
  busy: 'An external driver turn is already pending.',
  closed: 'The external driver run is closed.',
  cancelled: 'The external driver turn was cancelled.',
} as const;

export type ExternalDriverErrorCode = keyof typeof messages;

export class ExternalDriverError extends Error {
  constructor(readonly code: ExternalDriverErrorCode) {
    super(messages[code]);
    this.name = 'ExternalDriverError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isToolCall(value: unknown): value is ExternalDriverToolCall {
  return isRecord(value) && typeof value.name === 'string' && value.name.trim() !== '' && isRecord(value.input);
}

function validToolCalls(value: unknown): value is ExternalDriverToolCall[] {
  return Array.isArray(value) && value.length > 0 && value.every(isToolCall);
}

export function parseDriverReply(value: unknown): ExternalDriverReply | undefined {
  // The one-field envelope keeps text and tool execution mutually exclusive.
  if (!isRecord(value) || Object.keys(value).length !== 1) return undefined;
  if (typeof value.text === 'string' && value.text.trim() !== '') return { text: value.text };
  if (validToolCalls(value.toolCalls)) {
    return { toolCalls: value.toolCalls.map(({ name, input }) => ({ name, input })) };
  }
  return undefined;
}
