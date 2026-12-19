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
