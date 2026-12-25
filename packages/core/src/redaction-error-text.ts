/**
 * The one masking step for text about to be saved in a local error record. Secrets and personal
 * details go through the shared rules; the user folder in paths is written as `~`, which keeps file
 * names and line numbers. Reads no environment: the host passes its home folder.
 */
import { redactSecrets } from './redact.js';
import type { SecretRedactionPattern } from './redaction-patterns.js';
import { keepTextStart } from './redaction-cut.js';
import { textAt, thrownOwnStack, thrownStack } from './redaction-error-chain.js';
import { collectMatches, mergeSpans, type Span } from './redaction-spans.js';
import { escapeRegExp } from './text/escape.js';

export interface ErrorTextRedactionOptions {
  /** The user's home folder. The usual `/Users`, `/home` and `C:\Users` folders are hidden without it. */
  homeDir?: string | undefined;
  /** Values the host knows to be secret. */
  exactSecrets?: ReadonlyArray<string | undefined | null> | undefined;
  /** Additional credential shapes for the sink receiving this error text. */
  extraPatterns?: readonly SecretRedactionPattern[] | undefined;
}

/** Longer input is cut at a word before masking, which bounds the work. */
const MAX_CHARS = 65_536;
/** Returned when the text could not be masked: unmasked text is never returned. */
const UNREADABLE = '[unreadable]';

// A path separator as written in a stack, a file URL or a JSON string (`\\`).
const SEPARATOR = String.raw`[\\/]{1,4}`;
// One user-name segment. It ends at a separator, whitespace or punctuation.
const NAME = String.raw`[^\\/\s:*?"<>|'()\[\],;]{1,64}`;
// Windows folder names may hold spaces, so a drive path reads on when a separator follows.
const DRIVE_NAME = String.raw`(?:[^\\/\r\n:*?"<>|]{1,64}(?=[\\/])|${NAME})`;
// What may stand between the start of a POSIX path and its user folder: a WSL drive, or where macOS,
// immutable Linux and network homes keep users.
const USERS_PARENT = String.raw`(?:(?:/mnt)?/[a-z](?=/Users/)|/System/Volumes/Data(?=/Users/)|/Volumes/[^/\r\n:]{1,64}(?=/Users/)|/(?:var|export)(?=/home/))`;
const USER_FOLDERS: readonly RegExp[] = [
  new RegExp(String.raw`(?<![A-Za-z0-9])[A-Za-z]:${SEPARATOR}Users${SEPARATOR}${DRIVE_NAME}`, 'gi'),
  // Not after a host name, so `example.com/home/page` stays readable.
  new RegExp(String.raw`(?<![\w.~-])${USERS_PARENT}?/(?:Users|home)/${NAME}`, 'g'),
];

/** How much of one error's text is kept, the same as the local store keeps. */
const MAX_KEPT_MESSAGE = 8_192;
const MAX_KEPT_STACK = 32_768;

export interface RedactedThrownText {
  readonly message: string | null;
  readonly stack: string | null;
}

/** Masked first and cut after, so a cut never leaves a secret too short to match. */
function maskedUpTo(text: string | null, max: number, options: ErrorTextRedactionOptions): string | null {
  return text === null ? null : keepTextStart({ text: redactErrorText({ text }, options), max });
}

export interface ThrownTextOptions extends ErrorTextRedactionOptions {
  /** `false` keeps only the thrown value's own stack, for a reader that parses its frames. */
  causes?: boolean | undefined;
}

/**
 * A thrown value's message and stack as they may leave the app: masked by `redactErrorText`. The
 * stack goes on with the `cause` chain and `AggregateError` members. A thrown string is its own
 * message. Never throws.
 * @complexity O(min(text length, 65,536)) per text.
 */
export function redactThrownText({ error }: { error: unknown }, options: ThrownTextOptions = {}): RedactedThrownText {
  const message = typeof error === 'string' ? error || null : textAt(error, 'message');
  return {
    message: maskedUpTo(message, MAX_KEPT_MESSAGE, options),
    stack: maskedUpTo(options.causes === false ? thrownOwnStack({ error }) : thrownStack({ error }), MAX_KEPT_STACK, options),
  };
}

/**
 * Passwords, keys, tokens, email addresses, phone numbers, the caller's exact secrets and the user
 * folder in paths, hidden. UUIDs, epoch times, error codes and file locations are kept. Never throws.
 * @complexity O(min(text length, 65,536)) for a fixed rule set and secret list.
 */
export function redactErrorText({ text }: { text: string }, options: ErrorTextRedactionOptions = {}): string {
  try {
    const kept = keepTextStart({ text, max: MAX_CHARS });
    // Secrets first: an exact secret must be matched against the text as written.
    const masked = redactSecrets({ input: kept }, { exactSecrets: options.exactSecrets ?? [], extraPatterns: options.extraPatterns ?? [] });
    return hideUserFolders({ text: masked, homeDir: options.homeDir });
  } catch {
    return UNREADABLE;
  }
}

function hideUserFolders({ text, homeDir }: { text: string; homeDir: string | undefined }): string {
  const spans: Span[] = [];
  const pass = { text, add: (start: number, end: number, category: string) => { spans.push({ start, end, category }); } };
  for (const regex of [...USER_FOLDERS, ...hostFolder({ homeDir })]) {
    collectMatches({ pass, regex, spanOf: (match, index) => ({ start: index, end: index + match[0].length, category: 'user_folder' }) });
  }
  let result = '';
  let cursor = 0;
  for (const { start, end } of mergeSpans(spans)) {
    result += `${text.slice(cursor, start)}~`;
    cursor = end;
  }
  return result + text.slice(cursor);
}

/** The host's home folder with either separator, plain or URL-encoded. */
function hostFolder({ homeDir }: { homeDir: string | undefined }): RegExp[] {
  if (!homeDir) return [];
  const segments = homeDir.split(/[\\/]+/).filter(Boolean);
  // A root or a bare drive is not a home folder; replacing it would rewrite every path.
  if (!segments.some((segment) => !/^[A-Za-z]:$/.test(segment))) return [];
  const lead = /^[\\/]/.test(homeDir) ? String.raw`[\\/]` : '';
  const body = segments.map((segment) => spellings({ segment })).join(SEPARATOR);
  // A one-segment home such as `/root` is also an ordinary folder name, so it must start the path.
  // A longer one is matched behind any prefix, such as a mounted volume.
  const start = segments.length === 1 ? String.raw`(?<![\w.~-])` : '';
  return [new RegExp(String.raw`${start}${lead}${body}(?![\w-]|\.\w)`, 'gi')];
}

function spellings({ segment }: { segment: string }): string {
  const plain = escapeRegExp({ text: segment });
  const encoded = encodeURI(segment);
  return encoded === segment ? plain : `(?:${plain}|${escapeRegExp({ text: encoded })})`;
}
