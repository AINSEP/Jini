import assert from 'node:assert/strict';
import { test } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import type { PdfListEntry } from '@jini-ai/office/pdf';
import type { DocumentsUi } from '../src/ports.js';
import PdfsPage from '../src/pdfs/PdfsPage.js';

const t = (message: string, values?: Record<string, unknown>) => message.replace('{count}', String(values?.['count']));
const ui = {
  useT: () => t, useFormats: () => ({ t, locale: 'en' }), formatSize: () => '1 KB', usePageHash: () => '',
  Glyph: () => null, IconButton: () => null, PageHeading: () => null, EmptyState: () => null,
} as unknown as DocumentsUi;
const entry = (id: string, pages: number | null) =>
  ({ id, name: `${id}.pdf`, pages, signing: { fields: 0, pending: 0 } }) as PdfListEntry;

test('a PDF row shows its page count when known and says nothing when it is not', async () => {
  const dom = new JSDOM('<main></main>');
  const container = dom.window.document.querySelector('main')!;
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  Object.assign(globalThis, globals);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<PdfsPage ui={ui} pdf={{} as never} library={{} as never}
      usePdfListHook={() => ({ entries: [entry('counted', 3), entry('unread', null)], error: '' })}
      usePageActionHook={() => ({ busy: false, status: '', error: '', run: async () => {} })}
      useImportsHook={() => ({ drop: () => {}, pick: () => {}, importing: false })} />));
    const rows = [...container.querySelectorAll('.jini-office-pdfs-meta')].map((row) => row.textContent);
    assert.deepEqual(rows, ['3 pages', '']);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
  }
});

for (const signingAvailable of [false, undefined]) {
  test(`the PDF list with signingAvailable ${signingAvailable} ${signingAvailable === false ? 'never mentions signing' : 'shows signing wording and badges'}`, async () => {
    const dom = new JSDOM('<main></main>');
    const container = dom.window.document.querySelector('main')!;
    const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
    Object.assign(globalThis, globals);
    const root = createRoot(container);
    const listUi = { ...ui, signingAvailable,
      PageHeading: ({ description }: { description?: string }) => (description ? <p>{description}</p> : null),
      EmptyState: ({ hint }: { hint?: string }) => <p>{hint}</p>,
    } as unknown as DocumentsUi;
    const signed = { ...entry('signed', 1), signed: true, signing: { fields: 1, pending: 0, signedCopyId: 'copy' } } as PdfListEntry;
    const render = (entries: PdfListEntry[]) => act(async () => root.render(<PdfsPage ui={listUi} pdf={{} as never} library={{} as never}
      usePdfListHook={() => ({ entries, error: '' })}
      usePageActionHook={() => ({ busy: false, status: '', error: '', run: async () => {} })}
      useImportsHook={() => ({ drop: () => {}, pick: () => {}, importing: false })} />));
    try {
      await render([signed]);
      const badges = [...container.querySelectorAll('.jini-office-pdfs-badge')].map((badge) => badge.textContent);
      assert.deepEqual(badges, signingAvailable === false ? [] : ['Signed copy', 'Signed']);
      await render([]);
      assert.deepEqual([...container.querySelectorAll('p')].map((line) => line.textContent), signingAvailable === false
        ? ['Drop a PDF above to read or fill it.']
        : ['Drop a PDF above to read, fill or sign it.']);
      // The drop area is the only add control and the only sentence asking for a file.
      assert.equal(container.querySelectorAll('.jini-office-pdfs-drop').length, 1);
      assert.equal(container.querySelector('.jini-office-pdfs-pick'), null);
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
    }
  });
}
