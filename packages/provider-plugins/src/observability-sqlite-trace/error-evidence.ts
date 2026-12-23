/** What a reported error leaves in the `errors` row when the capture policy keeps no content. */
export type TraceErrorText = 'type' | 'redacted';

export interface ErrorEvidence {
  readonly message: string;
  readonly stack?: string | undefined;
}

const MAX_CHAIN_DEPTH = 5;
const MAX_MEMBERS = 10;
// The frame pattern takes quadratic time on a long line, and a stack can be any text.
const MAX_LINES = 100;
const MAX_LINE_CHARS = 1_024;
// A name or code is kept only when it is shaped like a label: either can be assigned any text.
const NAME = /^[A-Za-z_$][\w$.]{0,63}$/;
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
// A V8 frame ending in a location. Anything else in a stack may be message text.
const FRAME = /^\s+at (?:.*[ (])?(?:(?:[a-z][a-z0-9-]*:|\/|[A-Za-z]:\\|\\\\).*:\d+:\d+|<anonymous>(?::\d+:\d+)?|native)\)?$/;

function read(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  try { return Reflect.get(value, key); } catch { return undefined; }
}

function typeLabel(error: unknown): string {
  const name = read(error, 'name');
  const type = error instanceof Error ? 'Error' : typeof error;
  const code = read(error, 'code');
  const label = typeof name === 'string' && NAME.test(name) ? name : type;
  return (typeof code === 'string' || typeof code === 'number') && CODE.test(String(code)) ? `${label} [${code}]` : label;
}

function frames(error: unknown): string[] {
  const stack = read(error, 'stack');
  if (typeof stack !== 'string') return [];
  const message = read(error, 'message');
  // The stack repeats the message, which can span lines shaped like frames. Cut through it first.
  const at = typeof message === 'string' && message !== '' ? stack.indexOf(message) : -1;
  const rest = at === -1 ? stack : stack.slice(at + (message as string).length);
  return rest.split('\n', MAX_LINES + 1).slice(1).filter(line => line.length <= MAX_LINE_CHARS && FRAME.test(line));
}

function linked(error: unknown): { title: string; error: unknown }[] {
  const cause = read(error, 'cause');
  const members = read(error, 'errors');
  return [
    ...(cause === undefined ? [] : [{ title: 'Caused by', error: cause }]),
    ...(Array.isArray(members) ? members.slice(0, MAX_MEMBERS) : [])
      .map((member: unknown, index) => ({ title: `Member ${index + 1}`, error: member })),
  ];
}

function locations(error: unknown, title: string, depth: number, seen: Set<unknown>): string[] {
  if (depth > MAX_CHAIN_DEPTH || seen.has(error)) return [];
  seen.add(error);
  return [
    `${title}${typeLabel(error)}`, ...frames(error),
    ...linked(error).flatMap(next => locations(next.error, `${next.title}: `, depth + 1, seen)),
  ];
}

/** `type` keeps the error's type, code and code locations, including causes; never a message. */
export function errorEvidence({ error, keepMessage }: { readonly error: unknown; readonly keepMessage: boolean }): ErrorEvidence {
  if (!keepMessage) return { message: typeLabel(error), stack: locations(error, '', 0, new Set()).join('\n') };
  return {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  };
}
