import { ToolInputError } from '@jini-ai/core';
import { describeFieldRefusal, findFieldFillRefusal } from '../guards.js';
import { assertPageKeyField } from '../page-interactions.js';
import type { PageDriver, PageKeyInput, PageScrollInput } from '../page-driver.js';
import type { DomPageDriverOptions, DomPageDriverRequired } from './dom-page-driver.js';
import { bindDomTargetInteractions, type DomTargetScope } from './dom-page-target-interactions.js';
import { publicElement } from './publication-filter.js';

type Root = DomPageDriverRequired['root'];
type TargetScope = Omit<DomTargetScope, 'region'> & { readonly root: Root };

function scrollTarget(
  { root, handle, restricted, region }: {
    root: Root; handle: string | undefined; restricted: boolean; region: (handle: string) => Element;
  },
): Element {
  if (handle !== undefined) return region(handle);
  if (restricted && root instanceof Element) return root;
  const document = root.isConnected ? root.ownerDocument : null;
  if (!document || restricted) throw new ToolInputError({ message: 'This page has no scrollable viewport. Use a published scroll region instead.' });
  return document.scrollingElement ?? document.documentElement;
}

function scrollPosition({ element, input }: { element: Element; input: PageScrollInput }): number {
  const maximum = Math.max(0, element.scrollHeight - element.clientHeight);
  if (input.handle !== undefined && (maximum === 0 || element.clientHeight === 0)) {
    throw new ToolInputError({ message: 'The published region is not scrollable. Use page.scroll without a handle for the viewport.' });
  }
  if (input.amount === 'top') return 0;
  if (input.amount === 'bottom') return maximum;
  const step = element.clientHeight / (input.amount === 'half' ? 2 : 1);
  const delta = input.direction === 'up' ? -step : step;
  return Math.min(maximum, Math.max(0, element.scrollTop + delta));
}

function focusInRoot({ root }: { root: Root }): Element | null {
  const tree = root.getRootNode();
  const focus = tree instanceof ShadowRoot ? tree.activeElement : root.ownerDocument?.activeElement;
  return focus && root.contains(focus) ? focus : null;
}

function keyTarget(
  { scope, handle }: { scope: TargetScope; handle: string | undefined },
): HTMLElement {
  const target = handle === undefined ? focusInRoot(scope) : scope.findControl({ handle, action: 'pressKey' });
  if (!(target instanceof HTMLElement)) {
    throw new ToolInputError({ message: 'Page focus is outside this app or not a keyboard target. Supply a focusable published handle.' });
  }
  scope.assertActive({ element: target, handle: handle ?? 'focused control', action: 'pressKey' });
  assertPageKeyField({ field: scope.describeField(target) });
  return target;
}

function keyEventOptions({ target, stroke }: { target: HTMLElement; stroke: PageKeyInput }): KeyboardEventInit {
  const { modifiers, key } = stroke;
  const mod = modifiers.includes('Mod');
  const apple = /Mac|iPhone|iPad|iPod/.test(target.ownerDocument.defaultView?.navigator.platform ?? '');
  const shift = modifiers.includes('Shift');
  return {
    key: key === 'Space' ? ' ' : /^[a-z]$/i.test(key) ? (shift ? key.toUpperCase() : key.toLowerCase()) : key,
    bubbles: true, cancelable: true, composed: true,
    ctrlKey: modifiers.includes('Control') || (mod && !apple),
    metaKey: modifiers.includes('Meta') || (mod && apple),
    altKey: modifiers.includes('Alt'),
    shiftKey: shift,
  };
}

function dispatchKey(
  { scope, stroke }: { scope: TargetScope; stroke: PageKeyInput },
  { signal }: { signal?: AbortSignal } = {},
): void {
  signal?.throwIfAborted();
  const target = keyTarget({ scope, handle: stroke.handle });
  if (stroke.handle !== undefined) {
    scope.reveal({ element: target });
    signal?.throwIfAborted();
    target.focus({ preventScroll: true });
    // Focus handlers may replace or repurpose the control before the key actually lands.
    if (focusInRoot(scope) !== target || keyTarget({ scope, handle: stroke.handle }) !== target) {
      throw new ToolInputError({ message: 'The keyboard target did not keep focus. Inspect the page before trying again.' });
    }
  }
  const init = keyEventOptions({ target, stroke });
  signal?.throwIfAborted();
  // Synthetic events drive app handlers, not browser chrome or privileged default actions.
  target.dispatchEvent(new KeyboardEvent('keydown', init));
  signal?.throwIfAborted();
  if (publicElement({ element: target })) target.dispatchEvent(new KeyboardEvent('keyup', init));
}

interface HistoryEntry {
  readonly index: number;
  readonly key: string;
  readonly url: string | null;
  readonly sameDocument: boolean;
}

interface AppHistory {
  readonly currentEntry: HistoryEntry | null;
  entries(): readonly HistoryEntry[];
  traverseTo(key: string): { committed: Promise<unknown>; finished: Promise<unknown> };
}

function previousAppEntry(
  { history, location }: { history: AppHistory | undefined; location: Location },
): HistoryEntry | undefined {
  const current = history?.currentEntry;
  if (!history || !current || location.origin === 'null') return undefined;
  const previous = history.entries().find(({ index }) => index === current.index - 1);
  // Only a same-document entry is guaranteed not to initiate a new load that might redirect.
  if (!previous?.sameDocument || previous.url === null) return undefined;
  try {
    return new URL(previous.url, location.href).origin === location.origin ? previous : undefined;
  } catch {
    return undefined;
  }
}

function appHistoryTarget({ root }: { root: Root }): { history: AppHistory; previous: HistoryEntry } {
  const view = root.isConnected ? root.ownerDocument?.defaultView : undefined;
  const history = (view as (Window & { navigation?: AppHistory }) | null | undefined)?.navigation;
  const previous = view && previousAppEntry({ history, location: view.location });
  if (!history || !previous) {
    throw new ToolInputError({ message: 'No previous same-origin app history entry can be verified. Use page.navigate to open a published page.' });
  }
  return { history, previous };
}

async function goBackInApp({ root }: { root: Root }, { signal }: { signal?: AbortSignal } = {}): Promise<void> {
  signal?.throwIfAborted();
  const { history, previous } = appHistoryTarget({ root });
  try {
    const { committed, finished } = history.traverseTo(previous.key);
    await Promise.all([committed, finished]);
  } catch {
    signal?.throwIfAborted();
    throw new ToolInputError({ message: 'The app did not complete the history move. Inspect the current page before navigating again.' });
  }
  signal?.throwIfAborted();
}

function fileInput({ scope, handle }: { scope: TargetScope; handle: string }): HTMLInputElement {
  const element = scope.findControl({ handle, action: 'uploadFile' });
  if (!(element instanceof HTMLInputElement) || element.type !== 'file') {
    throw new ToolInputError({ message: 'The published target is not a file input. Select the handle of a file input.' });
  }
  scope.assertActive({ element, handle, action: 'uploadFile' });
  // File inputs are categorically blocked by fill. Lift only that type check for uploads.
  const field = scope.describeField(element);
  const refusal = field && findFieldFillRefusal({ field: { ...field, type: 'text' } });
  if (refusal) throw new ToolInputError({ message: `refusing to upload a file: ${describeFieldRefusal({ refusal })}` });
  return element;
}

async function resolveFile(
  { resolveUpload, fileRef }: { resolveUpload: NonNullable<DomPageDriverOptions['resolveUpload']>; fileRef: string },
  { signal }: { signal?: AbortSignal } = {},
): Promise<File> {
  let abort: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
  });
  try {
    const request = Promise.resolve().then(() => { signal?.throwIfAborted(); return resolveUpload(fileRef); });
    return await Promise.race([request, interrupted]);
  } catch {
    signal?.throwIfAborted();
    throw new ToolInputError({ message: 'The host could not resolve that file reference. Choose an available file through the app.' });
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
  }
}

function assignFile({ input, file }: { input: HTMLInputElement; file: File }): void {
  if (!(file instanceof File)) throw new ToolInputError({ message: 'The host did not supply a File for that reference.' });
  try {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
  } catch {
    throw new ToolInputError({ message: 'The renderer could not set the file input. Use the app’s file picker instead.' });
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function uploadIntoInput(
  { scope, resolveUpload, handle, fileRef }: {
    scope: TargetScope; resolveUpload: NonNullable<DomPageDriverOptions['resolveUpload']>; handle: string; fileRef: string;
  },
  options: { signal?: AbortSignal } = {},
): Promise<void> {
  options.signal?.throwIfAborted();
  const input = fileInput({ scope, handle });
  const file = await resolveFile({ resolveUpload, fileRef }, options);
  options.signal?.throwIfAborted();
  if (fileInput({ scope, handle }) !== input) {
    throw new ToolInputError({ message: 'The upload target changed while resolving the file. Inspect the page and choose the input again.' });
  }
  scope.reveal({ element: input });
  options.signal?.throwIfAborted();
  assignFile({ input, file });
}

export function bindDomPageInteractions(
  { scope, region, clearControl }: { scope: TargetScope; region: (handle: string) => Element; clearControl: (required: { element: Element; handle: string }) => void },
  { resolveUpload, publication, reorder }: Pick<DomPageDriverOptions, 'resolveUpload' | 'publication' | 'reorder'> = {},
): Pick<PageDriver, 'scroll' | 'pressKey' | 'goBack' | 'uploadFile' | 'hover' | 'drag' | 'setChecked' | 'readText' | 'clear'> {
  return {
    ...bindDomTargetInteractions({ scope: { ...scope, region }, clearControl }, { reorder, visitor: Boolean(publication) }),
    async scroll(input, { signal } = {}) {
      signal?.throwIfAborted();
      const element = scrollTarget({ root: scope.root, handle: input.handle, restricted: Boolean(publication), region });
      const top = scrollPosition({ element, input });
      const before = element.scrollTop;
      if (typeof element.scrollTo === 'function') element.scrollTo({ top, behavior: 'instant' });
      else element.scrollTop = top;
      return element.scrollTop !== before;
    },
    // Visitor publications authorize specific actions, not arbitrary keyboard handlers, history or uploads.
    ...(!publication ? {
      async pressKey(stroke: PageKeyInput, options: { signal?: AbortSignal } = {}): Promise<void> {
        dispatchKey({ scope, stroke }, options);
      },
      goBack: (_required: Record<string, never>, options: { signal?: AbortSignal } = {}): Promise<void> =>
        goBackInApp(scope, options),
      ...(resolveUpload ? {
        uploadFile: (input: { handle: string; fileRef: string }, options: { signal?: AbortSignal } = {}): Promise<void> =>
          uploadIntoInput({ scope, resolveUpload, ...input }, options),
      } : {}),
    } : {}),
  };
}
