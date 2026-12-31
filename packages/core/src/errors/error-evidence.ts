/** @file What a reported error says about itself: its type and code, its code locations and, when the
 * app keeps error text, its message and stack. */
import { errorChain, thrownOwnStack } from '../redaction.js';

/** What a reported error leaves in the `errors` row when the capture policy keeps no content. */
export type TraceErrorText = 'type' | 'redacted';

export interface ErrorEvidence {
  readonly message: string;
  readonly stack?: string | undefined;
}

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

function locations(error: unknown): string[] {
  return errorChain({ error }).flatMap(link => [`${link.title}${typeLabel(link.error)}`, ...frames(link.error).slice(0, 8)]);
}

function linkedStack(error: Error): string | undefined {
  const own = thrownOwnStack({ error });
  const links = errorChain({ error }).slice(1);
  if (!links.length) return own ?? undefined;
  const lines = own && own.length <= 8192 ? [own] : [typeLabel(error), ...frames(error).slice(0, 5)];
  for (const link of links) {
    const message = typeof link.error === 'string' ? link.error : read(link.error, 'message');
    const detail = typeof message === 'string' && message.length <= 1024 ? ': ' + message : '';
    lines.push(link.title + typeLabel(link.error) + detail, ...frames(link.error).slice(0, 5));
  }
  return lines.join('\n');
}

/** `type` keeps the error's type, code and code locations, including causes; never a message. */
export function errorEvidence({ error, keepMessage }: { readonly error: unknown; readonly keepMessage: boolean }): ErrorEvidence {
  if (!keepMessage) return { message: typeLabel(error), stack: locations(error).join('\n') };
  return {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? linkedStack(error) : undefined,
  };
}
