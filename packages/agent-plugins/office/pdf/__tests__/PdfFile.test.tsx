import assert from 'node:assert/strict';
import { test } from 'vitest';
import { initialPdfView, type PdfBridge, type PdfViewerPort } from '@jini-ai/office/pdf';
import { JSDOM } from 'jsdom';
import { act, type ReactNode } from 'react';
import type { DocumentsUi } from '../src/ports.js';
import PdfFile from '../src/pdf/PdfFile.js';

for (const signingAvailable of [false, true, undefined]) {
  test(`a /sign address with signingAvailable ${signingAvailable} ${signingAvailable === false ? 'opens a fillable PDF without signing' : 'opens signing'}`, async () => {
    const signing = signingAvailable !== false;
    const dom = new JSDOM('<main></main>', { pretendToBeVisual: true });
    const { document } = dom.window;
    const container = document.querySelector('main')!;
    const globals = { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true,
      requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
      cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window), ResizeObserver: class { observe() {} disconnect() {} } };
    Object.assign(globalThis, globals);
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(container);
    const t = (message: string) => message;
    const invoked: unknown[][] = [];
    let stateReads = 0;
    const viewer: PdfViewerPort<HTMLCanvasElement> = { open: async () => ({ kind: 'ok', value: {
      pageCount: 1, text: async () => ({ kind: 'error', message: 'No page text' }),
      render: async () => ({ kind: 'ok', value: undefined }), close: async () => {},
    } }) };
    const bridge = {
      onViewChanged: () => () => {}, onChanged: () => () => {},
      signing: { state: async () => { stateReads++; return { saved: null, draft: {
        revision: 1, fields: [], appearances: {}, signedCopy: { id: 'copy', name: 'copy.pdf' },
      } }; } },
    } as unknown as PdfBridge;
    let guard: { unsaved(): boolean; version(): unknown; save(): Promise<unknown> } | undefined;
    const ui = { signingAvailable,
      guardClose: (input: typeof guard) => { guard = input; return () => { guard = undefined; }; },
      useT: () => t, useFormats: () => ({ t, locale: 'en', number: String, date: String, list: (values: string[]) => values.join(', ') }),
      pageEntity: () => ({}), pageTab: () => ({}), diagnostic: (message: string) => message,
      IconButton: ({ label, icon: _icon, ...props }: { label: string; icon: string }) => <button type="button" aria-label={label} {...props} />,
      RecordBacklinks: () => null, bindPdfViewer: () => viewer, readPdfView: async () => ({ ...initialPdfView, panelOpen: true }),
      invoke: async (...call: unknown[]) => { invoked.push(call); return { kind: 'ok', value: { drafts: [{ id: 'copy' }] } }; },
      // Only the tab names matter with signing on; its panel content needs far more of the host.
      ViewerSheet: ({ tabs, content, children }: { tabs: { id: string }[]; content: ReactNode; children: ReactNode }) =>
        <div><nav>{tabs.map(({ id }) => id).join(',')}</nav>{children}{!signing && content}</div>,
    } as unknown as DocumentsUi;
    const loaded = { error: '', file: { bytes: new Uint8Array(), electronicSigned: false, inspection: { kind: 'ok', value: {
      encrypted: false, signed: false, xfa: false,
      fields: [{ name: 'full name', type: 'text', value: '', options: [], widgets: [] }],
    } } } } as never;
    const fileSheet = { tabs: { details: null, tags: null, actions: null }, summary: null };
    try {
      await act(async () => root.render(<PdfFile ui={ui} id="test" bridge={bridge} signRoute fileSheet={fileSheet}
        usePdfFileHook={() => loaded} />));
      assert.equal(container.querySelector('nav')?.textContent,
        signing ? 'fields,signers,sign,details,tags,actions' : 'fields,details,tags,actions');
      assert.equal(stateReads > 0, signing);
      assert.equal(Boolean(container.querySelector('button[aria-label="Show signing tools"], button[aria-label="Hide signing tools"]')), signing);
      assert.deepEqual(invoked, signing ? [['pdf.set_view', { id: 'test', panel: 'sign' }]] : []);
      assert.equal(container.querySelector('[role=alert]'), null);
      if (!signing) assert.equal(container.querySelector<HTMLInputElement>('input[aria-label="full name"]')?.disabled, false);
      if (!signing) {
        const input = container.querySelector<HTMLInputElement>('input[aria-label="full name"]')!;
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
        await act(async () => {
          setter.call(input, 'New text');
          input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        });
        assert.equal(guard?.unsaved(), true);
        await act(async () => { await guard!.save(); });
        assert.deepEqual(invoked.at(-1), ['pdf.fill', { fileId: 'test', values: { 'full name': 'New text' } }]);
        assert.equal(guard?.unsaved(), false);
      }
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
    }
  });
}
