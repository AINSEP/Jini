import assert from 'node:assert/strict';
import { test } from 'vitest';
import { act } from 'react';
import { JSDOM } from 'jsdom';
import type { PdfBridge } from '@jini-ai/office/pdf';
import type { DocumentsUi } from '../src/ports.js';
import { mountPdfFile } from '../src/mount.js';

async function withRoot(run: (root: HTMLElement) => Promise<void>) {
  const dom = new JSDOM('<main></main>');
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  Object.assign(globalThis, globals);
  try {
    await run(dom.window.document.querySelector('main')!);
  } finally {
    dom.window.close();
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
  }
}

test('mountPdfFile shows one PDF, opens signing when asked, and destroy removes it', () => withRoot(async (container) => {
  const invoked: unknown[][] = [];
  const read: unknown[] = [];
  const t = (message: string) => message;
  const ui = {
    useT: () => t, diagnostic: (message: string) => message, RecordBacklinks: () => null, bindPdfViewer: () => ({}),
    readPdfView: () => new Promise(() => {}), invoke: async (...call: unknown[]) => { invoked.push(call); },
  } as unknown as DocumentsUi;
  // The file never arrives, so the view stays on its loading state.
  const pdf = { onViewChanged: () => () => {}, read: (input: unknown) => { read.push(input); return new Promise(() => {}); } } as unknown as PdfBridge;
  let mounted!: ReturnType<typeof mountPdfFile>;
  await act(async () => { mounted = mountPdfFile({ root: container, id: 'one', pdf, ui, signRoute: true }); });
  assert.equal(container.querySelector('.jini-office-pdf-document [role=status]')?.textContent, 'Reading PDF…');
  assert.equal(container.querySelector('.jini-office-pdfs-list'), null);
  assert.deepEqual(read, [{ id: 'one' }]);
  assert.deepEqual(invoked, [['pdf.set_view', { id: 'one', panel: 'sign' }]]);
  await act(async () => mounted.destroy());
  assert.equal(container.childElementCount, 0);
}));

test('mountPdfFile without the host ports says PDF support is unavailable', () => withRoot(async (container) => {
  let mounted!: ReturnType<typeof mountPdfFile>;
  await act(async () => { mounted = mountPdfFile({ root: container, id: 'one' }); });
  assert.equal(container.querySelector('[role=status]')?.getAttribute('data-code'), 'missing-capability');
  await act(async () => mounted.destroy());
}));
