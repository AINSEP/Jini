import { ToolInputError } from '@jini-ai/core';
import type { PageDragInput } from '@jini-ai/core/contracts/site/agentic-dom';
import { assertPageFieldWritable, normalizeAgentLabel } from './guards.js';
import type { OriginalPageInteraction, PageDriver, PageInteractionMethod } from './page-driver.js';
import { requireHandle } from './page-interactions.js';

type TargetMethod = Exclude<PageInteractionMethod, OriginalPageInteraction>;
type Options = { signal?: AbortSignal };

function dragInput({ input }: { input: Record<string, unknown> }): PageDragInput {
  const handle = requireHandle({ input });
  const { targetHandle, listHandle, index } = input;
  if (targetHandle !== undefined && listHandle === undefined && index === undefined) {
    return { handle, targetHandle: requireHandle({ input: { handle: targetHandle } }) };
  }
  if (targetHandle === undefined && Number.isSafeInteger(index) && (index as number) >= 0) {
    return { handle, listHandle: requireHandle({ input: { handle: listHandle } }), index: index as number };
  }
  throw new ToolInputError({ message: 'Use targetHandle alone, or listHandle and a zero-based index, for the drag destination' });
}

function textLimit({ value, minimum, label }: { value: unknown; minimum: number; label: string }): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) {
    throw new ToolInputError({ message: `Use a whole number of at least ${minimum} for ${label}` });
  }
  return value as number;
}

async function readPageText(
  { driver, handle, input }: { driver: PageDriver; handle: string; input: Record<string, unknown> },
  options: Options = {},
): Promise<{ text: string; nextCursor?: number; untrustedFields: readonly ['text'] }> {
  const cursor = textLimit({ value: input.cursor ?? 0, minimum: 0, label: 'cursor' });
  const limit = Math.min(4_000, textLimit({ value: input.maxChars ?? 1_000, minimum: 1, label: 'maxChars' }));
  const raw = await driver.readText!({ handle }, options);
  options.signal?.throwIfAborted();
  // Cursor offsets apply to the normalized public stream, never to positions in private markup.
  const chars = Array.from(normalizeAgentLabel({ raw }, { maxLength: Infinity }).text);
  const end = cursor + limit;
  return { text: chars.slice(cursor, end).join(''), ...(end < chars.length ? { nextCursor: end } : {}), untrustedFields: ['text'] };
}

async function clearPageField(
  { driver, handle }: { driver: PageDriver; handle: string },
  options: Options = {},
): Promise<{ cleared: string }> {
  assertPageFieldWritable({ field: await driver.describeField({ handle }), handle, verb: 'clear' });
  options.signal?.throwIfAborted();
  await driver.clear!({ handle }, options);
  return { cleared: handle };
}

export async function executeTargetInteraction(
  { driver, method, input }: { driver: PageDriver; method: TargetMethod; input: Record<string, unknown> },
  options: Options = {},
): Promise<unknown> {
  if (method === 'drag') {
    const drag = dragInput({ input });
    return { ...drag, method: await driver.drag!(drag, options) };
  }
  const handle = requireHandle({ input });
  switch (method) {
    case 'hover':
      await driver.hover!({ handle }, options);
      return { hovered: handle };
    case 'setChecked':
      return { handle, ...await driver.setChecked!({ handle, checked: input.checked as boolean }, options) };
    case 'clear':
      return clearPageField({ driver, handle }, options);
    case 'readText':
      return readPageText({ driver, handle, input }, options);
  }
}
