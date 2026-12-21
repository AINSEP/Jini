import assert from 'node:assert/strict';
import { test } from 'vitest';
import { initialPdfView, type PdfBridge } from '@jini-ai/office/pdf';
import type { PdfViewerPort } from '@jini-ai/office/pdf';
import { JSDOM } from 'jsdom';
import { act, useState } from 'react';
import type { DocumentsUi } from '../src/ports.js';
import { PdfViewer } from '../src/pdf/PdfViewer.js';

test('Escape in Find closes it and returns focus before Escape collapses the viewer sheet', async () => {
  const dom = new JSDOM('<main></main>', { pretendToBeVisual: true });
  const { document } = dom.window;
  const container = document.querySelector('main')!;
  const globals = { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true,
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window), ResizeObserver: class { observe() {} disconnect() {} } };
  Object.assign(globalThis, globals);
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(container);
  const t = (message: string) => message;
  const ui = { useT: () => t, useFormats: () => ({ t, locale: 'en', number: String, date: String, list: values => values.join(', ') }), pageEntity: () => ({}), pageTab: () => ({}),
    IconButton: ({ label, icon: _icon, ...props }) => <button type="button" aria-label={label} {...props} />,
  } satisfies Partial<DocumentsUi>;
  const viewer: PdfViewerPort<HTMLCanvasElement> = { open: async () => ({ kind: 'ok', value: {
    pageCount: 1, text: async () => ({ kind: 'error', message: 'No page text' }),
    render: async () => ({ kind: 'ok', value: undefined }), close: async () => {},
  } }) };
  const bytes = new Uint8Array();
  const bridge = {} as PdfBridge;
  const Harness = () => {
    const [state, setState] = useState({ ...initialPdfView, panelOpen: true, findOpen: true });
    return <div data-sheet-open={state.panelOpen} onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setState((current) => ({ ...current, panelOpen: false }));
    }}>
      <PdfViewer ui={ui as DocumentsUi} id="test" bytes={bytes} viewer={viewer} searchable bridge={bridge}
        view={{ state, change: (changes) => setState((current) => ({ ...current, ...changes })), error: '', observePage: () => {}, start: () => {} }} />
    </div>;
  };
  const escape = (element: Element) => act(async () => {
    element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  try {
    await act(async () => root.render(<Harness />));
    const find = container.querySelector('input[type=search]')!;
    const toggle = container.querySelector('button[aria-label="Find text in PDF"]')!;
    assert.ok(document.activeElement === find, 'Find receives focus when opened');
    await escape(find);
    assert.ok(!container.querySelector('input[type=search]'), 'Escape closes Find');
    assert.equal(container.firstElementChild?.getAttribute('data-sheet-open'), 'true');
    assert.ok(document.activeElement === toggle, 'Focus returns to the Find toolbar button');
    await escape(toggle);
    assert.equal(container.firstElementChild?.getAttribute('data-sheet-open'), 'false');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
  }
});
