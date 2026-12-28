import { SECRET_SHAPE_PATTERNS, type SecretRedactionPattern } from "@jini-ai/core";
import { pathContains } from "@jini-ai/core/primitives";
import { redactSecrets, redactSecretsInTurns, redactValue } from "@jini-ai/core/redaction";
import { redactRequestCredentials } from "./core/secrets-only.js";
import { posix, win32 } from "node:path";

const SENSITIVE_KEY_RE = /token|password|passwd|passphrase|passcode|secret|key|dsn|authorization|cookie|credentials?$/i;

const URL_QUERY_SECRET_RE = /([?&#])(token|password|secret|key|dsn|api[_-]?key|auth|access_token|refresh_token|id_token)(=)([^&\s#"']*)/gi;

// One-time codes that grant access. A bare `code=` outside a URL, `zipcode` and `error_code` stay.
const URL_CODE_RE = /([?&#](?:(?:activation|authorization|auth|device|user|recovery)[._-]?)?code=)(?!\[REDACTED)[^&\s#"']+/gi;

// Catch loose key=value pairs in log lines that aren't inside a URL — e.g. env
// dumps, command-line args, or json-line meta. The leading boundary stops it
// from matching mid-identifier (e.g. `not_a_token`). Order alternatives long-
// first so `access_token` wins over `token`.
const BARE_SECRET_RE = /(^|[\s,;])(access_token|refresh_token|id_token|api[_-]?key|password|secret|token|auth(?:orization)?)(=|:\s*)(?!(?:true|false|null|undefined)[)\]},.;]*(?:[\s"']|$))([^\s,;"']+)/gi;

// Bearer / Token / Basic auth schemes embed the secret after the scheme
// keyword, so the BARE pattern above stops at the space before `Bearer` and
// leaves the actual credential exposed. This pattern matches the scheme +
// credential as one unit. Case-insensitive: HTTP auth schemes are
// case-insensitive per RFC 7235 §2.1, and we routinely see lowercase
// `authorization: bearer …` in proxy / curl-style logs.
// Character class covers RFC 6750 token68 (ALPHA / DIGIT / "-" / "." / "_"
// / "~" / "+" / "/" / "=") plus ":" for Basic credentials. Missing "~"
// previously left tokens like `Bearer abcd~efgh` partially exposed.
// Case-insensitive, so the class needs only one letter case.
const HTTP_AUTH_SCHEME_RE = /\b(Bearer|Token|Basic)\s+([a-z0-9._~\-+/=:]{4,})/gi;

// A quoted cookie string holds `name=value` pairs; the rules below stop at its opening quote.
// The name part before the first `=` excludes `=`, so the match stays linear.
const QUOTED_COOKIE_PAIRS_RE = /(cookie\\?["']?\s*[:=]\s*)(["'])(?!\[REDACTED)[^"'=\r\n]*=[^"'\r\n]*\2/gi;

// A list with bare items (`token=[a, b]`), or any list under a plural name, holds a secret in every
// item, so the whole list goes. Counts (`max_tokens`, `[1, 2]`) stay.
const PLURAL_NAMES = String.raw`(?:passwords|passphrases|secrets|client_secrets|api[_-]?keys|access_tokens|refresh_tokens|(?<![_-])tokens)`;
const SINGULAR_NAMES = String.raw`(?:password|passwd|passphrase|secret|api[_-]?key|access_token|refresh_token|auth_token|token)`;
const LIST_OPEN = String.raw`(?:\\?["'])?\s{0,8}[:=]\s{0,8}\[`;
const HOLDS_MORE_THAN_COUNTS = String.raw`(?![\s\d.,+-]*\])(?!\s*\[REDACTED)`;
const SECRET_LIST_RES = [
  String.raw`((?<![A-Za-z0-9])${SINGULAR_NAMES}${LIST_OPEN})${HOLDS_MORE_THAN_COUNTS}[^\[\]{}"'\r\n,]{0,512},[^\[\]{}"'\r\n]{1,4096}(?=\])`,
  String.raw`((?<![A-Za-z0-9])${PLURAL_NAMES}${LIST_OPEN})${HOLDS_MORE_THAN_COUNTS}[^\[\]{}\r\n]{1,4096}(?=\])`,
  String.raw`((?<![A-Za-z0-9])${PLURAL_NAMES}=)(?![\d.,+-]*(?![^\s&;]))[^\s,&;"'\[{]{1,512}(?:,[^\s,&;"']{1,512}){1,256}`,
].map(source => new RegExp(source, "gi"));

const REDACTED = "[REDACTED]";
// This module reports one marker for every kind.
const SHARED_MARKER_RE = /\[REDACTED:[a-z_0-9]+\]/g;

export interface RedactionOptions {
  username?: string | undefined;
  /**
   * Host-owned credential shapes (e.g. a product's own API-key format) that Jini's neutral catalog
   * cannot know. Injected per call, never registered globally; same shape as core's `redactSecrets`.
   */
  extraPatterns?: readonly SecretRedactionPattern[] | undefined;
}

/** `String.replace` needs a global pattern to replace every match; strip-then-append keeps an
 * already-global pattern valid (a duplicated `g` flag would throw). */
function replaceAll({ text, pattern }: { text: string; pattern: RegExp }, _options = {}): string {
  return text.replace(new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`), REDACTED);
}

function redactJsonObject(
  { value }: { value: object },
  opts: RedactionOptions = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key) && typeof raw === "string" && raw.length > 0) {
      out[key] = REDACTED;
    } else if (SENSITIVE_KEY_RE.test(key) && raw !== null && typeof raw === "object") {
      // Core decides whether the name really holds a secret, so `tokenUsage` objects stay readable.
      const masked = redactValue({ value: { [key]: raw } }, { redactPii: false }) as Record<string, unknown>;
      out[key] = redactJsonValue({ value: masked[key] }, opts);
    } else {
      out[key] = redactJsonValue({ value: raw }, opts);
    }
  }
  return out;
}

/** Returns a redacted copy; the required input value is separate from optional path policy. */
export function redactJsonValue({ value }: { value: unknown }, opts: RedactionOptions = {}): unknown {
  if (Array.isArray(value)) return value.map((entry) => redactJsonValue({ value: entry }, opts));
  if (value !== null && typeof value === "object") {
    return redactJsonObject({ value }, opts);
  }
  if (typeof value === "string") return redactText({ text: value }, opts);
  return value;
}

/** Redacts credentials while optional username policy masks that user's home paths. */
export function redactText({ text }: { text: string }, opts: RedactionOptions = {}): string {
  // Run the HTTP auth scheme replacement first so the credential after
  // `Bearer` / `Token` / `Basic` is captured before BARE_SECRET_RE swallows
  // the `Authorization: Bearer` prefix and stops at the space.
  // Lists, objects and cookie pairs under a secret name go first: the rules below would take only
  // their opening bracket and leave the later values readable.
  const listed = SECRET_LIST_RES.reduce((out, pattern) => out.replace(pattern, (_match, name) => `${name}${REDACTED}`), text);
  const contained = redactSecrets({ input: listed }, { containersOnly: true });
  // The shared header and userinfo rules go next: they read custom auth headers and quoted Digest
  // parameters as written, before the looser rules below take only the first word of them.
  // Markers the text already carries keep their kind; only the ones added here become the plain one.
  const kept = new Set<string>(contained.match(SHARED_MARKER_RE));
  const shared = redactRequestCredentials({ text: contained }).text.replace(SHARED_MARKER_RE, marker => kept.has(marker) ? marker : REDACTED);
  const cookies = shared.replace(QUOTED_COOKIE_PAIRS_RE, (_match, name, quote) => `${name}${quote}${REDACTED}${quote}`);
  let out = cookies.replace(HTTP_AUTH_SCHEME_RE, (_match, scheme) => `${scheme} ${REDACTED}`);
  out = out.replace(URL_QUERY_SECRET_RE, (_match, sep, name, eq) => `${sep}${name}${eq}${REDACTED}`);
  out = out.replace(URL_CODE_RE, (_match, name) => `${name}${REDACTED}`);
  out = out.replace(BARE_SECRET_RE, (_match, lead, name, sep) => `${lead}${name}${sep}${REDACTED}`);
  // Text redaction shares only the credential catalog; diagnostic IDs and paths must remain
  // readable, so the kernel's general-purpose redaction policy is deliberately not invoked.
  for (const { pattern } of SECRET_SHAPE_PATTERNS) out = replaceAll({ text: out, pattern });
  for (const { regex } of opts.extraPatterns ?? []) out = replaceAll({ text: out, pattern: regex });
  const username = opts.username;
  if (username && username.length > 1) {
    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`/Users/${escaped}(?=[/"\\s])`, "g"), "/Users/<USER>");
    out = out.replace(new RegExp(`\\\\Users\\\\${escaped}(?=[\\\\"\\s])`, "g"), "\\Users\\<USER>");
    out = out.replace(new RegExp(`/home/${escaped}(?=[/"\\s])`, "g"), "/home/<USER>");
  }
  return out;
}

/** Redacts valid JSON recursively and falls back to text redaction for invalid JSON. */
export function redactJsonText({ text }: { text: string }, opts: RedactionOptions = {}): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return redactText({ text }, opts);
  }
  return JSON.stringify(redactJsonValue({ value: parsed }, opts), null, 2);
}

/*
 * What goes into a support bundle. The core masking function runs first, so it reads each value as
 * written; this module's rules run after it for the named user's folders.
 */

// A credential rule reads across white space only after these, so a text is never cut there.
const RUNS_ON_RE = /(?::|\bbearer|\btoken|\bbasic)$/i;
// Characters one turn masks.
const BUNDLE_PIECE_CHARS = 128 * 1024;

function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** True when no rule above can match across `at`: it follows white space that no rule reads over. */
function isSafeCut({ text, at }: { text: string; at: number }): boolean {
  if (!/\s/.test(text.charAt(at - 1))) return false;
  let last = at - 1;
  while (last > 0 && /\s/.test(text.charAt(last - 1))) last -= 1;
  return !RUNS_ON_RE.test(text.slice(Math.max(0, last - 8), last));
}

/** Where the piece that starts at `from` ends: the last safe cut within `size`, else the next one. */
function pieceEnd({ text, from, size }: { text: string; from: number; size: number }): number {
  const limit = from + size;
  if (limit >= text.length) return text.length;
  for (let at = limit; at > from + size / 2; at -= 1) if (isSafeCut({ text, at })) return at;
  let at = limit + 1;
  while (at < text.length && !isSafeCut({ text, at })) at += 1;
  return at;
}

/**
 * Masks a bundle's text file: core masking, then {@link redactText}. The output is that of the two in
 * one go, with the event loop given a turn between pieces so that a large log does not hold the app.
 */
export async function redactBundleTextInTurns(
  { text }: { text: string }, { pieceChars = BUNDLE_PIECE_CHARS, ...opts }: RedactionOptions & { pieceChars?: number } = {},
): Promise<string> {
  const extra = opts.extraPatterns ? { extraPatterns: opts.extraPatterns } : {};
  const masked = await redactSecretsInTurns({ input: text }, { ...extra, turn, windowChars: pieceChars });
  const pieces: string[] = [];
  for (let from = 0; from < masked.length;) {
    await turn();
    const end = pieceEnd({ text: masked, from, size: Math.max(1, pieceChars) });
    pieces.push(redactText({ text: masked.slice(from, end) }, opts));
    from = end;
  }
  return pieces.join("");
}

/** Field names count as labels, so a value under `password` is masked whatever its shape. */
export function redactBundleValue({ value }: { value: unknown }, opts: RedactionOptions = {}): unknown {
  return redactJsonValue({ value: redactValue({ value }, { extraPatterns: opts.extraPatterns ?? [] }) }, opts);
}

/**
 * {@link redactJsonText} for a bundle file. A whole JSON document is masked in one go, because masking
 * by field name needs it parsed; anything else, JSON lines and a cut-off tail included, is masked in turns.
 */
export async function redactBundleJsonText({ text }: { text: string }, opts: RedactionOptions = {}): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return redactBundleTextInTurns({ text }, opts);
  }
  return JSON.stringify(redactBundleValue({ value: parsed }, opts), null, 2);
}

// Delimited stack/quoted paths may contain spaces. Other paths end at whitespace or punctuation.
// Each alternative consumes one path in a forward scan; no nested repetitions or wildcard retries.
// `<`/`>` stay inside a plain path: an upstream username redaction yields `/Users/<USER>/…`, whose
// tail would otherwise escape after a masked `/Users/` prefix.
// How a local path starts: a file URL, a drive letter, a UNC prefix, a home `~`, or a root `/`.
const BACKTICK = "`";
const LOCAL_PATH_START = String.raw`(?:file:\/\/|[A-Za-z]:[\\/]|\\\\|~[\\/]|\/)`;
const DELIMITED_LOCAL_PATH = String.raw`(["'(])(${LOCAL_PATH_START}[^"'()\r\n]*)(["')])`;
const BARE_LOCAL_PATH = String.raw`(^|[\s="'(<[\]{},;${BACKTICK}])(${LOCAL_PATH_START}[^\s"'${BACKTICK}()[\]{},;]*)`;
const LOCAL_PATH_RE = new RegExp(`${DELIMITED_LOCAL_PATH}|${BARE_LOCAL_PATH}`, "g");
const QUOTED_LOCAL_PATH_RE = new RegExp(String.raw`(["'])(${LOCAL_PATH_START}[^"'\r\n]*)\1`, "g");

/** Decode local file URLs independently of the host OS; invalid URLs are always masked. O(n). */
function decodedLocalPath({ value }: { value: string }, _options = {}): string | undefined {
  // Treat ~ as a lexical root, never expand it using the current user's home directory.
  if (value.startsWith('~/')) return `/${value}`;
  // A home-relative Windows path (`~\…`, as a host's home redaction writes it) gets a UNC-shaped root.
  if (value.startsWith('~\\')) return `\\\\${value}`;
  if (!value.startsWith('file://')) return value;
  try {
    const url = new URL(value);
    const pathname = decodeURIComponent(url.pathname);
    if (url.hostname && url.hostname !== 'localhost') return `\\\\${url.hostname}${pathname.replace(/\//g, '\\')}`;
    return pathname.replace(/^\/([A-Za-z]:\/)/, '$1');
  } catch { return undefined; }
}

/** Keep only a lexically contained app-relative path; no filesystem or cwd is consulted. O(nr). */
function maskedLocalPath({ value, keepRoots }: { value: string; keepRoots: readonly string[] }, _options = {}): string {
  // Isolated root markers have no coordinates and need no containment check without retained roots.
  if (value === '/' && keepRoots.length === 0) return '<path>';
  const coordinates = /(?::\d+){1,2}$/.exec(value)?.[0] ?? '';
  const path = decodedLocalPath({ value: value.slice(0, value.length - coordinates.length) });
  if (path === undefined) return `<path>${coordinates}`;
  return `${retainedPath({ path, keepRoots }) ?? '<path>'}${coordinates}`;
}

/** The first retained root containing `path`, as `app:///<relative>`; undefined outside all roots. O(r). */
function retainedPath({ path, keepRoots }: { path: string; keepRoots: readonly string[] }, _options = {}): string | undefined {
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path);
  const paths = windows ? win32 : posix;
  for (const entry of keepRoots) {
    const root = decodedLocalPath({ value: entry });
    if (root === undefined || !paths.isAbsolute(root)) continue;
    if (pathContains({ root, target: path }, { separator: windows ? '\\' : '/', caseSensitive: !windows })) {
      return `app:///${paths.relative(root, path).split(paths.sep).join('/')}`;
    }
  }
  return undefined;
}

/**
 * Mask local paths in error text; explicitly retained roots expose only app-relative filenames.
 * Supports POSIX, home-relative, Windows, UNC and file URLs on every host OS. Never reads files.
 * @returns Masked text, with stack line/column suffixes preserved. Malformed file URLs are masked.
 * @complexity O(nr) time, O(n) output space for text length n and a fixed set of r retained roots.
 */
export function maskLocalPaths(
  { text }: { text: string }, { keepRoots = [] }: { keepRoots?: readonly string[] } = {},
): string {
  // Consume quoted filenames first: parentheses and spaces are legal filename characters.
  const quotedText = text.replace(QUOTED_LOCAL_PATH_RE, (_match, quote: string, value: string) =>
    `${quote}${maskedLocalPath({ value, keepRoots })}${quote}`);
  return quotedText.replace(LOCAL_PATH_RE, (_match, open: string | undefined, quoted: string | undefined, close: string, lead: string, plain: string) => {
    const masked = maskedLocalPath({ value: quoted ?? plain, keepRoots });
    return quoted === undefined ? `${lead}${masked}` : `${open}${masked}${close}`;
  });
}
