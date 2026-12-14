import { ToolInputError } from '@jini-ai/core';
import { isValidElementHandle } from '@jini-ai/core/agent-handles';
import type { AgentElementRole, FieldDescriptor } from '@jini-ai/core/agent-handles';
import { describeFieldRefusal, findFieldReadRefusal } from './guards.js';
import type { OriginalPageInteraction, PageDriver, PageKeyInput, PageScrollInput, PageWaitInput } from './page-driver.js';

const MAX_WAIT_MS = 10_000;
const KEY_MODIFIERS = ['Mod', 'Control', 'Alt', 'Shift', 'Meta'] as const;
const NAMED_KEYS = /^(Enter|Escape|Tab|Arrow(?:Down|Left|Right|Up)|Home|End|PageUp|PageDown|Space|Backspace|Delete|Insert|F(?:[1-9]|1[0-2]))$/;

export function requireHandle({ input }: { input: Record<string, unknown> }): string {
  const value = input.handle;
  if (typeof value !== 'string' || !isValidElementHandle({ handle: value })) {
    throw new Error(
      '"handle" must be a published element handle from page.find_elements — '
      + 'lowercase words joined by single hyphens, never a CSS selector',
    );
  }
  return value;
}

function optionalHandle({ input }: { input: Record<string, unknown> }): { handle?: string } {
  return input.handle === undefined ? {} : { handle: requireHandle({ input }) };
}

function keyModifier({ token }: { token: string }): PageKeyInput['modifiers'][number] {
  const normalized = token === 'Ctrl' ? 'Control' : token;
  const modifier = KEY_MODIFIERS.find(candidate => candidate === normalized);
  if (!modifier) throw new ToolInputError({ message: 'Use one key with the optional modifiers Mod, Control, Alt, Shift or Meta' });
  return modifier;
}

function keyInput({ input }: { input: Record<string, unknown> }): PageKeyInput {
  const raw = input.key as string;
  const parts = raw.length <= 64 ? raw.split('+') : [];
  const key = parts.pop() ?? '';
  if (!/^[a-z0-9]$/i.test(key) && !NAMED_KEYS.test(key)) {
    throw new ToolInputError({ message: 'Use one key such as Enter or one shortcut such as Mod+K' });
  }
  const modifiers = parts.map(token => keyModifier({ token }));
  if (new Set(modifiers).size !== modifiers.length) throw new ToolInputError({ message: 'Use each key modifier at most once' });
  return { key, modifiers, ...optionalHandle({ input }) };
}

/** Only secrecy refusals apply to a key, which can be intended for a non-text control. */
export function assertPageKeyField({ field }: { field: FieldDescriptor | null }): void {
  if (field === null) return;
  const refusal = findFieldReadRefusal({ field });
  if (refusal) throw new ToolInputError({ message: `refusing to press a key: ${describeFieldRefusal({ refusal })}` });
}

function boundedWaitText({ value, maximum }: { value: unknown; maximum: number }): string {
  return typeof value === 'string' && value.length <= maximum ? value.trim() : '';
}

function waitTarget({ input }: { input: Record<string, unknown> }): PageWaitInput['target'] {
  const { handle, text, role, name } = input;
  const choices = [handle, text, role ?? name].filter(value => value !== undefined);
  if (choices.length === 1) {
    if (handle !== undefined) return { handle: requireHandle({ input }) };
    const query = boundedWaitText({ value: text, maximum: 500 });
    if (query) return { text: query };
    const label = boundedWaitText({ value: name, maximum: 200 });
    if (role !== undefined && label) return { role: role as AgentElementRole, name: label };
  }
  throw new ToolInputError({ message: 'Use exactly one wait target: a handle, nonempty text (up to 500 characters), or a role with a nonempty name (up to 200 characters)' });
}

function waitInput({ input }: { input: Record<string, unknown> }): PageWaitInput {
  const timeout = input.timeoutMs as number;
  if (timeout < 0) throw new ToolInputError({ message: 'Use a nonnegative timeoutMs when waiting for a page target' });
  return { target: waitTarget({ input }), state: input.state as PageWaitInput['state'], timeoutMs: Math.min(timeout, MAX_WAIT_MS) };
}

function uploadInput({ input }: { input: Record<string, unknown> }): { handle: string; fileRef: string } {
  const handle = requireHandle({ input });
  const fileRef = input.fileRef as string;
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(fileRef)) {
    throw new ToolInputError({ message: 'Use an opaque file reference issued by the host, not a path or file content' });
  }
  return { handle, fileRef };
}

async function pressPageKey(
  { driver, input }: { driver: PageDriver; input: Record<string, unknown> },
  options: { signal?: AbortSignal } = {},
): Promise<{ pressed: true }> {
  const stroke = keyInput({ input });
  if (stroke.handle !== undefined) assertPageKeyField({ field: await driver.describeField({ handle: stroke.handle }) });
  options.signal?.throwIfAborted();
  await driver.pressKey!(stroke, options);
  return { pressed: true };
}

/**
 * Scrolls and reports measured movement: true or false from a driver that measures, null from a
 * legacy driver whose scroll returns void, so a caller never reads "unknown" as "did not move".
 */
async function scrollPage(
  { driver, input }: { driver: PageDriver; input: Record<string, unknown> },
  options: { signal?: AbortSignal } = {},
): Promise<{ scrolled: boolean | null }> {
  const moved = await driver.scroll!({
    direction: input.direction as PageScrollInput['direction'],
    amount: (input.amount as PageScrollInput['amount'] | undefined) ?? 'page',
    ...optionalHandle({ input }),
  }, options);
  options.signal?.throwIfAborted();
  return { scrolled: typeof moved === 'boolean' ? moved : null };
}

/** The manifest has already validated the shallow schema. Check cross-field rules before effects. */
export async function executePageInteraction(
  { driver, capabilityId, method, input }: {
    driver: PageDriver; capabilityId: string; method: OriginalPageInteraction; input: Record<string, unknown>;
  },
  options: { signal?: AbortSignal } = {},
): Promise<unknown> {
  options.signal?.throwIfAborted();
  if (typeof driver[method] !== 'function') throw new ToolInputError({ message: `This page does not offer ${capabilityId}` });

  switch (method) {
    case 'scroll':
      return scrollPage({ driver, input }, options);
    case 'pressKey':
      return pressPageKey({ driver, input }, options);
    case 'goBack':
      await driver.goBack!({}, options);
      return { wentBack: true };
    case 'waitFor':
      return { status: await driver.waitFor!(waitInput({ input }), options) };
    case 'uploadFile': {
      const upload = uploadInput({ input });
      await driver.uploadFile!(upload, options);
      return { uploaded: upload.handle };
    }
  }
}
