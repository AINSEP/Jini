import assert from 'node:assert/strict';
import { test } from 'vitest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import type { PdfSigningField, PdfSigningRect } from '@jini-ai/office/pdf';
import type { DocumentsUi } from '../src/ports.js';
import { PdfSigningPage } from '../src/pdf/PdfSigningPage.js';

const ui = { useT: () => (message: string) => message, pageEntity: () => ({}) } as unknown as DocumentsUi;
const original: PdfSigningField = {
  id: 'fixture-field', kind: 'signature', page: 1, x: 0.25, y: 0.25, width: 0.25, height: 0.125, required: true, signer: 'Sam Rivera',
};

function signingHarness() {
  const dom = new JSDOM('<main></main>');
  const container = dom.window.document.querySelector('main')!;
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  Object.assign(globalThis, globals);
  const root = createRoot(container);
  const writes: { rect: PdfSigningRect; revision: number }[] = [];
  let pending = Promise.withResolvers<void>();
  const Harness = () => {
    const [draft, setDraft] = useState({ field: original, revision: 2 });
    return <PdfSigningPage ui={ui} page={1} target={{ id: 'fixture-pdf', revision: draft.revision }} fields={[draft.field]}
      appearances={{}} suggestions={[]} busy={false} canPlace dragging={false} signer="Sam Rivera" add={() => {}} open={() => {}} edit={() => {}}
      update={async (field, rect, revision) => {
        writes.push({ rect, revision });
        await pending.promise;
        setDraft({ field: { ...field, ...rect }, revision: draft.revision + 1 });
      }} />;
  };
  const pointer = async (element: HTMLElement, type: string, x: number, y: number) => act(async () => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    element.dispatchEvent(event);
  });
  return { dom, container, globals, root, writes, Harness, pointer, resolve: () => pending.resolve(),
    reset: () => { pending = Promise.withResolvers<void>(); } };
}

test('the signing handles capture different drags, hold the preview through persistence and send the current revision', async () => {
  const { dom, container, globals, root, writes, Harness, pointer, resolve, reset } = signingHarness();
  try {
    await act(async () => root.render(<Harness />));
    const layer = container.querySelector<HTMLElement>('.jini-office-sign-layer')!;
    layer.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 800, 800);
    const resize = layer.querySelector<HTMLButtonElement>('.jini-office-sign-resize')!;
    const move = layer.querySelector<HTMLButtonElement>('.jini-office-sign-move')!;
    resize.setPointerCapture = move.setPointerCapture = () => {};
    const box = layer.querySelector<HTMLElement>('.jini-office-sign-tab')!;
    await pointer(resize, 'pointerdown', 400, 300);
    await pointer(resize, 'pointermove', 500, 400);
    assert.equal(box.style.width, '37.5%');
    assert.equal(writes.length, 0);
    await pointer(resize, 'pointerup', 500, 400);
    await pointer(resize, 'lostpointercapture', 500, 400);
    assert.deepEqual(writes, [{ rect: { x: 0.25, y: 0.25, width: 0.375, height: 0.25 }, revision: 2 }]);
    assert.equal(box.style.width, '37.5%');
    await act(async () => resolve());
    assert.equal(box.style.width, '37.5%');
    reset();
    await pointer(move, 'pointerdown', 199, 300);
    await pointer(move, 'pointermove', 299, 400);
    await pointer(move, 'pointerup', 299, 400);
    assert.deepEqual(writes[1], { rect: { x: 0.375, y: 0.375, width: 0.375, height: 0.25 }, revision: 3 });
    await act(async () => resolve());
    assert.equal(box.style.left, '37.5%');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
  }
});

test('a field that becomes active leaves the focus in its open settings panel', async () => {
  const { dom, container, globals, root } = signingHarness();
  const view = (active?: string) => <>
    <PdfSigningPage ui={ui} page={1} target={{ id: 'fixture-pdf', revision: 2 }} fields={[original]} active={active}
      appearances={{}} suggestions={[]} busy={false} canPlace dragging={false} signer="Sam Rivera" add={() => {}} open={() => {}} edit={() => {}}
      update={async () => {}} />
    <aside className="jini-office-sign-settings"><input /></aside>
  </>;
  try {
    await act(async () => root.render(view()));
    const input = container.querySelector('input')!;
    input.focus();
    await act(async () => root.render(view(original.id)));
    assert.equal(dom.window.document.activeElement, input);
    // With the focus outside a settings panel, the active field still takes it.
    await act(async () => root.render(view()));
    input.blur();
    await act(async () => root.render(view(original.id)));
    assert.equal(dom.window.document.activeElement, container.querySelector('.jini-office-sign-tab-value'));
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
  }
});
