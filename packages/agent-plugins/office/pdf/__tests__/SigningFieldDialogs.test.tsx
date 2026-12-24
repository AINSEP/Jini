import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { PdfSigningField } from '@jini-ai/office/pdf';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { DocumentsUi } from '../src/ports.js';
import { ApplySigningField } from '../src/pdf/SigningFieldDialogs.js';

test('a picked signing date is written in the field format, and an emptied one clears the box', async () => {
  const dom = new JSDOM('<main></main>', { pretendToBeVisual: true });
  const { document } = dom.window;
  dom.window.HTMLDialogElement.prototype.showModal = () => {};
  Object.assign(globalThis, { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  const container = document.querySelector('main')!;
  const root = createRoot(container);
  const ui = { useT: () => (message: string) => message, IconButton: () => null, Glyph: () => null } as unknown as DocumentsUi;
  const field = { id: 'date-1', kind: 'date', signer: '', required: true, page: 1, dateFormat: 'DD/MM/YYYY' } as PdfSigningField;
  await act(async () => root.render(<ApplySigningField ui={ui} field={field} busy={false} error=""
    close={() => {}} apply={() => {}} adopt={() => {}} />));
  const [picker, box] = container.querySelectorAll('input');
  const pick = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(picker, value);
    picker!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  try {
    await pick('2026-03-09');
    assert.equal(box!.value, '09/03/2026');
    await pick('');
    assert.equal(box!.value, '');
  } finally {
    await act(async () => root.unmount());
  }
});
