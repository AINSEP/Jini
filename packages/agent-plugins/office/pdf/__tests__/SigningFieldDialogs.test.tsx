import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { PdfSigningField } from '@jini-ai/office/pdf';
import { JSDOM } from 'jsdom';
import { act, useState } from 'react';
import type { DocumentsUi } from '../src/ports.js';
import { ApplySigningField, EditSigningField } from '../src/pdf/SigningFieldDialogs.js';
import { PdfSigningWorkspace } from '../src/pdf/PdfSigningWorkspace.js';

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

test('the field settings panel takes focus, closes on Escape and gives focus back', async () => {
  const dom = new JSDOM('<button>Open</button><main></main>', { pretendToBeVisual: true });
  const { document } = dom.window;
  Object.assign(globalThis, { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  const container = document.querySelector('main')!;
  const root = createRoot(container);
  const ui = { useT: () => (message: string) => message, IconButton: () => null } as unknown as DocumentsUi;
  const field = { id: 'name-1', kind: 'name', signer: '', required: true, page: 1 } as PdfSigningField;
  const opener = document.querySelector('button')!;
  opener.focus();
  let closed = 0;
  try {
    await act(async () => root.render(<EditSigningField ui={ui} field={field} busy={false} error="" draft={{ signer: '', required: true }}
      update={() => {}} change={() => {}} close={() => { closed += 1; }} />));
    const signer = container.querySelector('input')!;
    assert.equal(document.activeElement, signer);
    await act(async () => { signer.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    assert.equal(closed, 1);
    await act(async () => root.render(null));
    assert.equal(document.activeElement, opener);
  } finally {
    await act(async () => root.unmount());
  }
});

test('removing the last field from its settings can be undone and leaves the focus on the undo button', async () => {
  const dom = new JSDOM('<main></main>', { pretendToBeVisual: true });
  const { document } = dom.window;
  Object.assign(globalThis, { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  const container = document.querySelector('main')!;
  const root = createRoot(container);
  const t = (message: string) => message;
  const ui = { useT: () => t, useFormats: () => ({ t, number: String }),
    IconButton: ({ label, icon: _icon, ...props }: { label: string; icon: string }) => <button type="button" aria-label={label} {...props} />,
  } as unknown as DocumentsUi;
  const field = { id: 'name-1', kind: 'name', signer: '', required: true, page: 1 } as PdfSigningField;
  const cleared: string[] = [];
  // Only what the settings panel and the sheet summary read.
  const useWorkspace = () => {
    const [fields, setFields] = useState([field]);
    const [removedId, setRemovedId] = useState<string>();
    return {
      fields, removedId, pending: [], busy: false, canFinish: false,
      popup: fields.length ? { kind: 'edit', fieldId: field.id } : undefined,
      view: { state: { panelOpen: true, panel: 'fields' }, change: () => {} },
      placement: { setPlacement: () => {}, setDragging: () => {} },
      signing: { busy: false, error: '' }, review: {}, open: () => {},
      settings: { drafts: new Map(), save: () => {}, clear: (id: string) => cleared.push(id) },
      remove: async (fieldId: string) => { setFields([]); await Promise.resolve(); setRemovedId(fieldId); return true; },
    } as never;
  };
  try {
    await act(async () => root.render(<PdfSigningWorkspace ui={ui} bridge={{} as never} id="test" values={{}} view={{} as never}
      form={null} useSigningWorkspaceHook={useWorkspace} useAppearancesHook={() => ({}) as never}>
      {(_navigation, tools) => <>{tools.summary}</>}
    </PdfSigningWorkspace>));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Remove field"]')!.click());
    assert.equal(container.querySelector('.jini-office-sign-settings'), null);
    assert.equal(document.activeElement?.textContent, 'Undo field removal');
    assert.deepEqual(cleared, [field.id]);
  } finally {
    await act(async () => root.unmount());
  }
});
