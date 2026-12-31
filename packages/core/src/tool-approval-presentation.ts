import { stripControlSequences } from './text/sanitize-untrusted-text.js';
import { approvalText } from './contracts/site/approval-i18n.js';
import type { HumanConfirmSpec } from './contracts/site/human-confirm.js';
import { redactApprovalInput } from './approval-arguments.js';
import type { ToolApprovalFact } from './tool-metadata-types.js';
import type { ToolDescriptor } from './tool-registry.js';

export interface ToolApprovalPresentation {
  readonly toolId: string;
  readonly title: string;
  readonly summary: string;
  readonly facts?: readonly ToolApprovalFact[];
}

export type ToolApprovalFormatter = (required: { readonly input: unknown }, optional?: Record<string, never>) => {
  readonly summary: string;
  readonly facts?: readonly ToolApprovalFact[];
};

function bounded({ value, limit }: { value: unknown; limit: number }): string | undefined {
  return typeof value === 'string' ? value.trim().slice(0, limit) || undefined : undefined;
}

/** Optional display text supplied alongside a call, outside its arguments. */
export interface AssistantApprovalCopy {
  readonly title?: string;
  readonly explanation?: string;
}

/** Pick only the two display fields. Remove controls that could reorder card text. */
export function readAssistantApprovalCopy({ value }: { value: unknown }, _optional: Record<string, never> = {}): AssistantApprovalCopy | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const copy = value as Record<string, unknown>;
  const clean = (text: unknown, limit: number) => typeof text === 'string'
    ? bounded({ value: stripControlSequences({ text }).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ''), limit })
    : undefined;
  const title = clean(copy.title, 300);
  const explanation = clean(copy.explanation, 512);
  if (!title && !explanation) return undefined;
  return { ...(title && { title }), ...(explanation && { explanation }) };
}

/** The human sees the host's tool, arguments and action separately from optional assistant prose.
 * The confirmation renderer escapes its plain-text title and description. */
export function applyAssistantApprovalCopy(
  { spec, input, assistantApproval }: { spec: HumanConfirmSpec; input: unknown; assistantApproval?: AssistantApprovalCopy | undefined },
  { locale = 'en' }: { locale?: string } = {},
): HumanConfirmSpec {
  const copy = readAssistantApprovalCopy({ value: assistantApproval });
  if (!copy || spec.keepHostCopy) return spec;
  const { title, explanation } = copy;
  const context = spec.description ? `${spec.title} — ${spec.description}` : spec.title;
  return {
    ...spec,
    title: title ?? spec.title,
    ...(explanation === undefined ? {} : { description: explanation }),
    details: [
      { label: approvalText({ locale, key: 'Technical name' }), value: spec.toolId },
      { label: approvalText({ locale, key: 'Input' }), value: redactApprovalInput({ value: input, locale }) ?? {} },
      { label: approvalText({ locale, key: 'Action' }), value: context },
      ...spec.details,
    ],
  };
}

function safeFacts({ facts }: { facts: readonly ToolApprovalFact[] | undefined }): readonly ToolApprovalFact[] {
  if (!Array.isArray(facts)) return [];
  return facts.slice(0, 8).flatMap(fact => {
    const label = bounded({ value: fact?.label, limit: 120 });
    const value = bounded({ value: fact?.value, limit: 300 });
    return label && value ? [{ label, value }] : [];
  });
}

function summarize({ format, input }: { format: ToolApprovalFormatter | undefined; input: unknown }) {
  try {
    // A presentation formatter has no authority to mutate the execution-bound input.
    return format?.({ input: structuredClone(input) });
  } catch {
    return undefined;
  }
}

/** Present one validated call using only the registered wording and formatter. */
export function describeToolApproval(
  { descriptor, input, format }: { descriptor: ToolDescriptor; input: unknown; format?: ToolApprovalFormatter | undefined },
  _options: Record<string, never> = {},
): ToolApprovalPresentation {
  const { metadata } = descriptor;
  const title = bounded({ value: metadata?.title, limit: 300 }) ?? 'Review this action';
  const formatted = summarize({ format, input });
  const summary = bounded({ value: formatted?.summary, limit: 300 })
    ?? bounded({ value: metadata?.summary, limit: 300 }) ?? title;
  const facts = safeFacts({ facts: formatted?.facts });
  return { toolId: descriptor.id, title, summary, ...(facts.length === 0 ? {} : { facts }) };
}

/** Trusted lookup for one owner's card. Only a detached copy of the normalized input
 * is supplied. The signal ends on cancellation or when the lookup budget runs out. */
export type ToolApprovalDescriber = (required: {
  readonly input: unknown;
  readonly principalId: string;
  readonly signal: AbortSignal;
}, optional?: Record<string, never>) => Promise<ReturnType<ToolApprovalFormatter>>;

function withDescription(fallback: ToolApprovalPresentation, result: ReturnType<ToolApprovalFormatter>): ToolApprovalPresentation {
  const summary = bounded({ value: result.summary, limit: 300 });
  if (!summary) return fallback;
  const facts = [...(fallback.facts ?? []), ...safeFacts({ facts: result.facts })];
  return { ...fallback, summary, ...(facts.length ? { facts } : {}) };
}

/** The timer pair that ends a lookup; the platform's own by default. */
interface LookupTimers { readonly start: typeof setTimeout; readonly stop: typeof clearTimeout }
const PLATFORM_TIMERS: LookupTimers = { start: setTimeout, stop: clearTimeout };

/** Supplement the human confirmation only. Keep required facts, including durable
 * command targets, even when the lookup returns a different set of names.
 * @complexity O(n) in the input snapshot and displayed facts. */
export async function describeToolApprovalAsync(
  { input, principalId, describe, fallback }: {
    input: unknown; principalId: string; describe: ToolApprovalDescriber; fallback: ToolApprovalPresentation;
  },
  { signal, timers = PLATFORM_TIMERS }: { signal?: AbortSignal; timers?: LookupTimers } = {},
): Promise<ToolApprovalPresentation> {
  if (signal?.aborted) return fallback;
  const lookup = new AbortController();
  const stop = () => lookup.abort();
  const timer = timers.start(stop, 1_500);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    // The lookup may ignore cancellation. Never let it hold the card open indefinitely.
    const stopped = new Promise<undefined>(resolve => lookup.signal.addEventListener('abort', () => resolve(undefined), { once: true }));
    const result = await Promise.race([stopped, describe({ input: structuredClone(input), principalId, signal: lookup.signal })]);
    return result && !lookup.signal.aborted ? withDescription(fallback, result) : fallback;
  } catch {
    // Lookup failures can contain private directory data. Neither log them nor return them to the caller.
    return fallback;
  } finally {
    timers.stop(timer);
    signal?.removeEventListener('abort', stop);
  }
}
