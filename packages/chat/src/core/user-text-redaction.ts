/** One credential policy for chat text; secure card values must bypass this text-only boundary. */
import { redactSecretShapes, shannonEntropy, type RedactionRule } from '@jini-ai/observability/redaction/secrets-only';
import type { ChatMessage, SecretRedactionSignal } from './messages.js';
export type { SecretRedactionSignal } from './messages.js';

export interface UserTextRedaction {
  readonly text: string;
  readonly secretRedacted: boolean;
  readonly count: number;
}
interface RedactUserTextInputOptions {
  readonly secretField?: boolean;
  /** Opt in to opaque-token detection with exact IDs or whole-token patterns to exempt. */
  readonly safeIds?: readonly (string | RegExp)[];
}
export type RedactUserText = (required: { readonly text: string }, optional?: RedactUserTextInputOptions) => UserTextRedaction;
export interface UserTextRedactionOptions {
  /** Default on; hosts may supply a stricter credential policy without changing chat storage. */
  readonly redactUserText?: RedactUserText;
  /** Contains no user text or credential fragments. A host can offer its secure credential card. */
  readonly onSecretRedacted?: (signal: SecretRedactionSignal) => void;
}
export const SECRET_REDACTED_NOTICE = 'I removed what looked like a key from your message. If it was real, rotate it. Use the secure form to save it.';
export const CREDENTIAL_CARD_GUIDANCE = 'Use the secure form to save keys, tokens, passwords, and secrets. Chat answers are sent to the assistant.';
const REMOVED = '[token removed]';
const INTERNAL_REMOVED = '[REDACTED:chat_secret]';
const REDACTION_MARKER = /\[REDACTED:[^\[\]\r\n]+\]/g;
/** A person's own template (`password={pwd}`) is read back as typed; logs and errors stay strict. */
const chatPolicy = () => ({ additionalRules: CHAT_RULES, keepPlaceholders: true, wholeAccessKeyIds: true, preserveProse: true });
const CHAT_RULES: readonly RedactionRule[] = [
  { kind: 'chat_key', pattern: /(?<![A-Za-z0-9-])sk-[A-Za-z0-9_-]{16,}/g, replacement: () => INTERNAL_REMOVED },
  // Kept on top of the shared Slack rule: that rule refuses a token preceded by `-` (e.g. a URL path
  // segment `/-xoxb-…`), so without this rule such a token
  // would reach storage and model history. Only drop it once the shared rule covers that case.
  { kind: 'chat_key', pattern: /(?<![A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{16,}/g, replacement: () => INTERNAL_REMOVED },
  // Explicit authorization syntax catches even short values. Exempt scheme descriptions in prose.
  { kind: 'chat_bearer', pattern: /\bBearer[ \t]+(?!\[REDACTED)(?!(?:token|tokens|authentication|authorization|auth|scheme|credentials?)(?![\w.~+\/=-]))[\w.~+\/=-]+/gi, replacement: () => 'Bearer ' + INTERNAL_REMOVED },
];

// Match URL spans before wrappers so an opaque segment in URL markup stays a location.
const URL_OR_WRAPPED_WORD = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s<>"'\x60,;|\u200B-\u200D\uFEFF]+|(["'\x60(\[<{])([A-Za-z0-9_+\/\-]{32,}={0,2})(["'\x60)\]>}])/gi;
const SINGLE_WORD_LINE = /^([ \t]*)([A-Za-z0-9_+\/\-]{32,}={0,2})([ \t]*)$/gm;
const WRAPPER_END: Readonly<Record<string, string>> = { '"': '"', "'": "'", '`': '`', '(': ')', '[': ']', '<': '>', '{': '}' };

function looksLikePath({ word }: { readonly word: string }): boolean {
  // Slash alone is ambiguous. A readable directory prefix is stronger path evidence unless
  // the word also contains Base64-specific punctuation such as '+' or padding.
  return /^\/?[A-Za-z][a-z]{2,}(?:[A-Z][a-z]+|[-_][a-z0-9]+)*\//.test(word) && !/[+=]/.test(word);
}

function looksOpaque({ word }: { readonly word: string }): boolean {
  if (/^[a-f0-9]+$/i.test(word) || !/[a-z]/i.test(word) || !/\d/.test(word)) return false;
  return !looksLikePath({ word }) && shannonEntropy({ content: word }) >= 4;
}

function wholeIdPattern({ pattern }: { readonly pattern: RegExp }): RegExp {
  // Use a private, non-stateful matcher so repeated IDs don't depend on the host's lastIndex.
  return new RegExp(`^(?:${pattern.source})$`, pattern.flags.replace(/[gmy]/g, ''));
}

function redactOpaqueWords({ text, safeIds }: { readonly text: string; readonly safeIds: NonNullable<RedactUserTextInputOptions['safeIds']> }): { text: string; redactions: number } {
  const exactIds = new Set<string>();
  const patterns: RegExp[] = [];
  for (const id of safeIds) {
    if (typeof id === 'string') exactIds.add(id);
    else patterns.push(wholeIdPattern({ pattern: id }));
  }
  let redactions = 0;
  const mask = (word: string): string => {
    if (!looksOpaque({ word }) || exactIds.has(word) || patterns.some(pattern => pattern.test(word))) return word;
    redactions += 1;
    return INTERNAL_REMOVED;
  };
  // Limit guessing to isolated words instead of scanning opaque fragments inside ordinary prose.
  const cleaned = text.replace(URL_OR_WRAPPED_WORD, (match, open: string | undefined, word: string, close: string) =>
    open !== undefined && WRAPPER_END[open] === close ? `${open}${mask(word)}${close}` : match,
  ).replace(SINGLE_WORD_LINE, (_match, leading: string, word: string, trailing: string) => `${leading}${mask(word)}${trailing}`);
  return { text: cleaned, redactions };
}

function preserveLiteralMarkers(text: string) {
  // Existing removal markers must survive a second pass through assignment rules (api_key=…).
  // Reserve indices up front so a long input cannot force repeated scans or longer placeholders.
  const reserved = new Set(Array.from(text.matchAll(/\[REDACTED:chat_literal_\d+\]/g), match => match[0]));
  const literalMarkers = new Map<string, string>();
  let unsafeMarkers = 0;
  let nextIndex = 0;
  const protectedText = text.replace(REDACTION_MARKER, marker => {
    // Check the input marker before protecting it so a label or credential inside is still masked.
    if (redactSecretShapes({ text: marker, policy: chatPolicy() }).redactions > 0) {
      unsafeMarkers += 1;
      return INTERNAL_REMOVED;
    }
    let key: string;
    do { key = `[REDACTED:chat_literal_${nextIndex++}]`; } while (reserved.has(key));
    literalMarkers.set(key, marker);
    return key;
  }).replaceAll(REMOVED, INTERNAL_REMOVED);
  return { protectedText, literalMarkers, unsafeMarkers };
}

/** Masks recognisable secrets only (shared rules plus the chat rules above); paths, file names, ids and prose stay as typed.
 * With `safeIds`, also checks opaque words in wrappers or on their own lines. */
export function redactUserText({ text }: { readonly text: string }, { secretField = false, safeIds }: RedactUserTextInputOptions = {}): UserTextRedaction {
  const { protectedText, literalMarkers, unsafeMarkers } = preserveLiteralMarkers(text);
  const base = redactSecretShapes({ text: protectedText, policy: chatPolicy() });
  // The allowlist only applies to guesses, never to a recognizable key or labeled credential.
  const opaque = safeIds === undefined ? { text: base.text, redactions: 0 } : redactOpaqueWords({ text: base.text, safeIds });
  let count = base.redactions + opaque.redactions + unsafeMarkers;
  let cleaned = opaque.text;
  // A labelled credential answer can be a short password with no recognisable shape at all.
  if (secretField && cleaned.trim() !== '' && cleaned !== INTERNAL_REMOVED) {
    cleaned = INTERNAL_REMOVED;
    count = Math.max(1, count);
  }
  return { text: cleaned.replace(REDACTION_MARKER, marker => literalMarkers.get(marker) ?? REMOVED), secretRedacted: count > 0, count };
}

/** Prepare before storage OR model dispatch. Return only sanitized content and non-secret metadata. */
export function redactUserMessage<T extends { readonly role: string; readonly content: string }>(
  { message }: { readonly message: T }, options: UserTextRedactionOptions = {},
): { readonly message: T; readonly secretRedacted: boolean; readonly count: number } {
  if (message.role !== 'user') return { message, secretRedacted: false, count: 0 };
  const result = (options.redactUserText ?? redactUserText)({ text: message.content });
  const signal = result.secretRedacted ? { secretRedacted: true as const, count: result.count } : undefined;
  if (signal) options.onSecretRedacted?.(signal);
  return {
    message: { ...message, content: result.text, ...(signal ? { secretRedaction: signal } : {}) },
    secretRedacted: result.secretRedacted, count: result.count,
  };
}

/** Also protects replay of historical text accepted before the guard was installed. */
export function redactUserHistory({ history }: { readonly history: readonly ChatMessage[] }, options: UserTextRedactionOptions = {}): ChatMessage[] {
  return history.map(message => redactUserMessage({ message }, options).message);
}

/** Redact model input and append the host's non-secret card guidance once, using the redaction
 * signal rather than display text. `secretRedacted` carries an earlier ingress/composer signal;
 * persistence must continue to use redactUserText/redactUserMessage without the model note. */
export function guardUserText(
  { text }: { readonly text: string },
  options: { readonly modelNote?: string; readonly secretRedacted?: boolean; readonly redactUserText?: RedactUserText } = {},
): string {
  const safe = (options.redactUserText ?? redactUserText)({ text }, {});
  if (!safe.secretRedacted && options.secretRedacted !== true) return safe.text;
  if (!options.modelNote || safe.text.includes(options.modelNote)) return safe.text;
  return `${safe.text}\n\n${options.modelNote}`;
}
