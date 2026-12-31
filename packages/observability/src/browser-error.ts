/** @file How a page's error crosses to the server: its name, code, message, stack and what caused it.
 * It must stay browser-safe: the page encodes with it and the server rebuilds with it. */
import { crashFacts } from '@jini-ai/core/errors/group';
import { redactErrorText, redactSecrets } from '@jini-ai/core/redaction';
import { describeReportedError } from './errors.js';
import { errorProperty, localError } from './local-error.js';
import { redactedError } from './redacted-error.js';

export interface BrowserError {
  name?: string;
  code?: string;
  message: string;
  stack?: string;
  cause?: BrowserError;
  errors?: BrowserError[];
}

// A name or code is sent only when it is shaped like a label: either can be assigned any text.
export const ERROR_NAME = /^[A-Za-z_$][\w$.]{0,63}$/;
export const ERROR_CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
export const MAX_CAUSE_DEPTH = 5;
/** Causes and grouped errors together, not counting the reported error itself. */
export const MAX_LINKED_ERRORS = 8;

// A cause is cut shorter than the error itself, so a full chain still fits in one batch.
const LINKED_LIMITS = { message: 512, stack: 1024 };
const OWN_LIMITS = { message: 1024, stack: 2048 };

interface Walk { readonly exactSecrets: readonly string[]; readonly seen: Set<unknown>; left: number }

function labelled(value: unknown, pattern: RegExp, { exactSecrets }: Walk): string | undefined {
  // A DOMException's numeric code 0 means it has none.
  if ((typeof value !== 'string' && typeof value !== 'number') || value === 0) return undefined;
  const text = redactSecrets({ input: String(value) }, { exactSecrets });
  return pattern.test(text) ? text : undefined;
}

function identity(error: unknown, walk: Walk): Pick<BrowserError, 'name' | 'code'> {
  const name = labelled(errorProperty(error, 'name'), ERROR_NAME, walk);
  const code = labelled(errorProperty(error, 'code'), ERROR_CODE, walk);
  return { ...(name && name !== 'Error' ? { name } : {}), ...(code ? { code } : {}) };
}

function safeStack(error: unknown, safe: string, exactSecrets: readonly string[]) {
  const mask = (text: string) => redactErrorText({ text }, { exactSecrets });
  const facts = crashFacts({ message: errorProperty(error, 'message'), stack: errorProperty(error, 'stack') }, undefined, mask);
  const frames = facts.stack?.split('\n').slice(1).flatMap(line => {
    const match = /^    at (?:async )?(?:([\w.$]+) \()?([\w.-]+):(\d+):(\d+)\)?$/.exec(mask(line));
    if (!match) return [];
    const [, name, file, row, column] = match;
    const location = `/${file}:${row}:${column}`;
    return [name ? `    at ${name} (${location})` : `    at ${location}`];
  }) ?? [];
  return [`Error: ${safe}`, ...frames].join('\n');
}

function texts(error: unknown, depth: number, { exactSecrets }: Walk): Pick<BrowserError, 'message' | 'stack'> {
  const limits = depth === 0 ? OWN_LIMITS : LINKED_LIMITS;
  const { message, stack } = describeReportedError({ error: redactedError({ error }, { exactSecrets }) });
  // A thrown string as a cause has no stack of its own; redaction would give it this port's.
  const own = depth === 0 || error instanceof Error ? stack : undefined;
  const safe = redactErrorText({ text: message }).slice(0, limits.message);
  return { message: safe, ...(own ? { stack: safeStack(error, safe, exactSecrets).slice(0, limits.stack) } : {}) };
}

function linked(value: unknown, depth: number, walk: Walk): BrowserError | undefined {
  if (value === undefined || value === null || depth > MAX_CAUSE_DEPTH || walk.left === 0 || walk.seen.has(value)) return undefined;
  walk.left -= 1;
  return encode(value, depth, walk);
}

function links(error: unknown, depth: number, walk: Walk): Pick<BrowserError, 'cause' | 'errors'> {
  const cause = linked(errorProperty(error, 'cause'), depth, walk);
  const members = errorProperty(error, 'errors');
  const errors = (Array.isArray(members) ? members.slice(0, MAX_LINKED_ERRORS) : [])
    .flatMap((member: unknown) => linked(member, depth, walk) ?? []);
  return { ...(cause ? { cause } : {}), ...(errors.length > 0 ? { errors } : {}) };
}

function encode(value: unknown, depth: number, walk: Walk): BrowserError {
  walk.seen.add(value);
  const local = localError(value);
  return { ...texts(local, depth, walk), ...identity(local, walk), ...links(local, depth + 1, walk) };
}

/** What the page sends for a thrown value, redacted and bounded. A cycle is visited once. */
export function browserErrorOf({ error, exactSecrets }: { error: unknown; exactSecrets: readonly string[] }): BrowserError {
  return encode(error, 0, { exactSecrets, seen: new Set(), left: MAX_LINKED_ERRORS });
}

/** The `Error` a recorder is given for a page's report, with the same name, code and causes. */
export function rebuiltError({ name, code, message, stack, cause, errors }: BrowserError): Error {
  const error = new Error(message);
  if (name !== undefined) error.name = name;
  // The server-generated stack describes the relay. Only retain a supplied, redacted browser stack.
  if (stack === undefined) delete error.stack;
  else error.stack = stack;
  return Object.assign(error,
    code === undefined ? {} : { code },
    cause === undefined ? {} : { cause: rebuiltError(cause) },
    errors === undefined ? {} : { errors: errors.map(rebuiltError) });
}
