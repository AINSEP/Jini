/**
 * A card with a scrolling details pane is capped at its frame's height, so the body box alone can
 * never ask for a taller frame. This runs the bridge script a real document emits against a layout
 * model of that cap, with a host that sizes the frame from each report. jsdom does no layout.
 */
import { describe, expect, it } from 'vitest';
import { renderConfirmationDocument, type ConfirmationSurfaceSpec } from '../../surfaces/confirmation.js';

const BODY_PADDING = 32;
/** Card chrome outside the pane: padding, actions and status. */
const CHROME = 120;

const SPEC: ConfirmationSurfaceSpec = {
  title: 'Delete tab?',
  details: [{ label: 'Tab', value: 'tab-1' }],
  detailDisclosure: { label: 'Details', details: [{ label: 'Input', value: { tabId: 'tab-1', timeoutMs: 30000 } }] },
  confirm: { label: 'Delete', toolName: 'confirm_delete', params: {} },
  cancel: { label: 'Cancel', toolName: 'confirm_delete', params: {} },
};

async function mountInFrame(spec: ConfirmationSurfaceSpec, { cap = Number.POSITIVE_INFINITY } = {}) {
  const doc = new DOMParser().parseFromString(renderConfirmationDocument(spec), 'text/html');
  let frame = 150;
  let content = 300;
  const reports: number[] = [];
  const rect = (height: () => number) => ({ getBoundingClientRect: () => ({ height: height() }) });
  const hasPane = doc.querySelector('.mcpui-confirmation-content') !== null;
  const paneHeight = () => Math.max(0, Math.min(content, frame - BODY_PADDING - CHROME));
  const contentBox = rect(() => content);
  const pane = { ...rect(paneHeight), firstElementChild: contentBox };
  const body = rect(() => (hasPane ? paneHeight() : content) + CHROME + BODY_PADDING);

  const observed = new Map<{ getBoundingClientRect(): { height: number } }, number>();
  let deliver = () => {};
  class FakeResizeObserver {
    constructor(callback: () => void) { deliver = callback; }
    observe(target: ReturnType<typeof rect>) { observed.set(target, target.getBoundingClientRect().height); }
  }
  /** Fires the observer until nothing it watches changes size, as a browser does between frames. */
  const settle = () => {
    for (let pass = 0; pass < 10; pass += 1) {
      const changed = [...observed].filter(([target, last]) => target.getBoundingClientRect().height !== last);
      if (changed.length === 0) return;
      for (const [target] of changed) observed.set(target, target.getBoundingClientRect().height);
      deliver();
    }
    throw new Error('the frame height never settled');
  };

  let listener: (event: { data: unknown }) => void = () => {};
  let requestId: unknown;
  const fakeWindow = {
    parent: {
      postMessage(message: { method?: string; id?: unknown; params?: { height: number } }) {
        if (message.method === 'ui/initialize') requestId = message.id;
        if (message.method === 'ui/notifications/size-changed') {
          reports.push(message.params!.height);
          frame = Math.min(message.params!.height, cap);
        }
      },
    },
    addEventListener: (_type: string, handler: typeof listener) => { listener = handler; },
  };
  const fakeDocument = {
    documentElement: { setAttribute() {} },
    body,
    querySelectorAll: () => (hasPane ? [pane] : []),
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  new Function('window', 'document', 'ResizeObserver', doc.querySelector('script')!.textContent!)(
    fakeWindow, fakeDocument, FakeResizeObserver,
  );
  listener({ data: { jsonrpc: '2.0', id: requestId, result: {} } });
  await Promise.resolve();
  await Promise.resolve();
  settle();

  return {
    reports,
    frame: () => frame,
    hidden: () => (hasPane ? content - paneHeight() : 0),
    resizeContent(height: number) { content = height; settle(); },
  };
}

describe('confirmation frame height', () => {
  const natural = (content: number) => content + CHROME + BODY_PADDING;

  it.each([
    ['with a details disclosure', SPEC],
    ['without one', { ...SPEC, detailDisclosure: undefined } as unknown as ConfirmationSurfaceSpec],
  ])('grows to show every row on first render and follows Details opening and closing, %s', async (_name, spec) => {
    const card = await mountInFrame(spec);
    expect(card.frame()).toBe(natural(300));
    expect(card.hidden()).toBe(0);

    card.resizeContent(640);
    expect(card.frame()).toBe(natural(640));
    expect(card.hidden()).toBe(0);

    card.resizeContent(300);
    expect(card.frame()).toBe(natural(300));
  });

  it('keeps asking for the full height while a host ceiling makes the pane scroll', async () => {
    const card = await mountInFrame(SPEC, { cap: 260 });
    expect(card.frame()).toBe(260);
    expect(card.reports.at(-1)).toBe(natural(300));

    card.resizeContent(640);
    expect(card.frame()).toBe(260);
    expect(card.reports.at(-1)).toBe(natural(640));

    card.resizeContent(40);
    expect(card.frame()).toBe(natural(40));
  });
});
