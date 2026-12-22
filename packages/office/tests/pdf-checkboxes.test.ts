import { PDFDocument, rgb } from 'pdf-lib';
import { expect, test } from 'vitest';
import { createNodePdf } from '../src/pdf/adapters/node.js';
import { blankId, createBlankCache } from '../src/pdf/signing/signing-blanks.js';
import { planSigningBatch } from '../src/pdf/signing/signing-fields.js';
import { blankCaption, resolveBlank } from '../src/pdf/tools/signing-placements.js';

test('a flat page reports outlined and typed checkboxes, and only a checkbox field fits one', async () => {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 800]);
  page.drawRectangle({ x: 60, y: 700, width: 12, height: 12, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  page.drawText('Individual', { x: 80, y: 702, size: 10 });
  // A small filled square is a bullet.
  page.drawRectangle({ x: 60, y: 660, width: 8, height: 8, color: rgb(0, 0, 0) });
  page.drawText('[ ] Yes', { x: 60, y: 600, size: 10 });
  const layout = await createNodePdf().layout({ bytes: await document.save() });
  if (layout.kind !== 'ok') throw new Error('layout failed');
  const boxes = layout.value[0]!.lines.filter(({ source }) => source === 'checkbox');
  expect(boxes.map(({ near }) => near)).toEqual(['Individual', '[ ] Yes']);
  expect(boxes[0]).toMatchObject({ x: 0.1, y: 0.125, width: 0.02, height: 0.015 });

  const blanks = createBlankCache();
  blanks.remember('file', layout.value);
  const signing = { blank: blanks.read } as unknown as Parameters<typeof resolveBlank>[0];
  const placement = { blankId: blankId('file', 1, boxes[0]!), signer: '', required: true } as const;
  expect(resolveBlank(signing, 'file', { ...placement, kind: 'checkbox', value: true }))
    .toMatchObject({ x: 0.1, y: expect.closeTo(0.11, 4), width: 0.02, height: 0.015, initialValue: true });
  expect(() => resolveBlank(signing, 'file', { ...placement, kind: 'text' })).toThrow('This blankId is a printed checkbox.');
});

test('a page with too many blanks lists 200 and counts the rest', async () => {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 800]);
  for (let index = 0; index < 205; index++) {
    page.drawRectangle({ x: 20 + (index % 20) * 28, y: 40 + Math.floor(index / 20) * 28, width: 12, height: 12, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  }
  const layout = await createNodePdf().layout({ bytes: await document.save() });
  if (layout.kind !== 'ok') throw new Error('layout failed');
  expect(layout.value[0]!.lines).toHaveLength(200);
  expect(layout.value[0]!.omittedLines).toBe(5);
});

test('a date placed on a blank without a label is judged by the text printed beside it', async () => {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 800]);
  page.drawText('Date of birth: __________', { x: 60, y: 700, size: 10 });
  page.drawText('Name: __________ Date: __________', { x: 60, y: 600, size: 10 });
  const layout = await createNodePdf().layout({ bytes: await document.save(), forSigning: true });
  if (layout.kind !== 'ok') throw new Error('layout failed');
  const blanks = createBlankCache();
  blanks.remember('file', layout.value);
  const signing = { blank: blanks.read } as unknown as Parameters<typeof resolveBlank>[0];
  const lines = layout.value[0]!.lines.filter(({ source }) => source === 'underscore');
  const placements = [lines[0]!, lines[2]!].map((line) => {
    const id = blankId('file', 1, line);
    return { ...resolveBlank(signing, 'file', { blankId: id, kind: 'date', signer: '', required: true }), caption: blankCaption(signing, 'file', id) };
  });
  const saved = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
  const { draft } = planSigningBatch({ revision: 1, signer: null, fields: [], appearances: {} }, saved, { placements }, '2026-12-22T12:00:00.000Z');
  expect(draft.fields.map(({ value }) => Boolean(value))).toEqual([false, true]);
});

test('a label in its own run names the blank, and an unnamed blank is never dated', async () => {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 800]);
  page.drawText('Date of birth', { x: 60, y: 700, size: 10 });
  page.drawText('__________', { x: 200, y: 700, size: 10 });
  page.drawText('Today\'s date:', { x: 60, y: 600, size: 10 });
  page.drawText('__________', { x: 200, y: 600, size: 10 });
  page.drawLine({ start: { x: 60, y: 400 }, end: { x: 200, y: 400 }, thickness: 1 });
  const layout = await createNodePdf().layout({ bytes: await document.save(), forSigning: true });
  if (layout.kind !== 'ok') throw new Error('layout failed');
  const blanks = createBlankCache();
  blanks.remember('file', layout.value);
  const signing = { blank: blanks.read } as unknown as Parameters<typeof resolveBlank>[0];
  const { lines } = layout.value[0]!;
  expect(lines.map(({ source }) => source)).toEqual(['underscore', 'underscore', 'rule']);
  expect(lines.map((line) => blankCaption(signing, 'file', blankId('file', 1, line)))).toEqual(['Date of birth', 'Today\'s date:', '']);
  const placements = lines.map((line) => {
    const id = blankId('file', 1, line);
    return { ...resolveBlank(signing, 'file', { blankId: id, kind: 'date', signer: '', required: true }), caption: blankCaption(signing, 'file', id) };
  });
  const saved = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
  const { draft } = planSigningBatch({ revision: 1, signer: null, fields: [], appearances: {} }, saved, { placements }, '2026-12-22T12:00:00.000Z');
  expect(draft.fields.map(({ value }) => Boolean(value))).toEqual([false, true, false]);
});
