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
