import { withPrivateCause } from '@jini-ai/core/redaction';
import { decodeToolGapEntry } from '../../../core/tool-gaps.js';
import type { LegacyConversation, LegacySnapshot, Pad, TranscriptMessage } from './sqlite-types.js';

const MALFORMED = 'Legacy conversation data is malformed. Nothing was imported.';

function record({ value }: { value: unknown }, _optional: Pad = {}): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(MALFORMED);
  return value as Record<string, unknown>;
}

function identity({ value, seen }: { value: unknown; seen: Set<string> }, _optional: Pad = {}): void {
  if (typeof value !== 'string' || value.length === 0 || seen.has(value)) throw new Error(MALFORMED);
  seen.add(value);
}

/** Validate the shared transcript fields; all additional JSON fields remain host-owned. */
function messages({ value }: { value: unknown }, _optional: Pad = {}): TranscriptMessage[] {
  if (!Array.isArray(value)) throw new Error(MALFORMED);
  const seen = new Set<string>();
  for (const entry of value) {
    const row = record({ value: entry });
    identity({ value: row.id, seen });
    if (typeof row.role !== 'string' || typeof row.content !== 'string') throw new Error(MALFORMED);
    // Preflight serialization before any SQL writes. Malformed host values never become a receipt.
    encodeConversationJson({ value: row, failureMessage: MALFORMED });
  }
  return value as TranscriptMessage[];
}

function conversation({ value, seen }: { value: unknown; seen: Set<string> }, _optional: Pad = {}): LegacyConversation {
  const row = record({ value });
  identity({ value: row.id, seen });
  if (row.title !== null && typeof row.title !== 'string') throw new Error(MALFORMED);
  if (typeof row.createdAt !== 'number' || !Number.isFinite(row.createdAt)) throw new Error(MALFORMED);
  if (typeof row.updatedAt !== 'number' || !Number.isFinite(row.updatedAt)) throw new Error(MALFORMED);
  const validated = messages({ value: row.messages });
  return { id: row.id as string, title: row.title, createdAt: row.createdAt, updatedAt: row.updatedAt, messages: validated };
}

/** Reject a damaged snapshot as a whole, including damaged audit rows, rather than losing history. */
export function validateLegacySnapshot({ value }: { value: unknown }, _optional: Pad = {}): LegacySnapshot {
  const root = record({ value });
  if (!Array.isArray(root.conversations)) throw new Error(MALFORMED);
  const seen = new Set<string>();
  const conversations = root.conversations.map(value => conversation({ value, seen }));
  const gaps: unknown = root.toolGaps === undefined ? [] : root.toolGaps;
  if (!Array.isArray(gaps)) throw new Error(MALFORMED);
  const toolGaps = gaps.map(value => {
    const json = encodeConversationJson({ value, failureMessage: MALFORMED });
    const decoded = decodeToolGapEntry({ json });
    if (decoded === null) throw new Error(MALFORMED);
    return { id: decoded.id, json: encodeConversationJson({ value: decoded, failureMessage: MALFORMED }) };
  });
  return { conversations, toolGaps };
}

/** Serialization errors may quote private content; only the operation's safe explanation escapes. */
export function encodeConversationJson({ value, failureMessage }: {
  value: unknown; failureMessage: string;
}, _optional: Pad = {}): string {
  try {
    const json = JSON.stringify(value);
    if (json !== undefined) return json;
  } catch (cause) { /* Report without a raw serialization error or source value. */
    throw withPrivateCause({ error: new Error(failureMessage), cause });
  }
  throw new Error(failureMessage);
}

/** A JSON parse error can include transcript bytes. Preserve the database and report safe context. */
export function decodeConversationJson<Value>({ json, kind }: {
  json: string; kind: 'message' | 'audit entry';
}, _optional: Pad = {}): Value {
  try { return JSON.parse(json) as Value; }
  catch (cause) {
    const error = new Error(`Stored conversation ${kind} could not be read. Restore the conversation database before trying again.`);
    throw withPrivateCause({ error, cause });
  }
}
