import { PDFDocument, rgb } from 'pdf-lib';
import { expect, test } from 'vitest';
import type { PDFPageProxy } from 'pdfjs-dist';
import { readPageLayout } from '../src/pdf/adapters/page-layout.js';
import { createNodePdf } from '../src/pdf/adapters/node.js';
import { blankId, createBlankCache } from '../src/pdf/signing/signing-blanks.js';
import { planSigningBatch, updatedDraft } from '../src/pdf/signing/signing-fields.js';
import { blankCaption, resolveBlank } from '../src/pdf/tools/signing-placements.js';
import { signingField } from '../src/pdf/tools/signing-schemas.js';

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

test('dense painted rules let a pending desktop task run and keep sorted, deduplicated lines', async () => {
  const count = 4200;
  const points = Array.from({ length: count }, (_, index) => [10, count - index, 80, count - index]);
  points.push(points[0]!, points.at(-1)!);
  const ops = { save: 0, restore: 1, transform: 2, constructPath: 3, endPath: 4 };
  const page = {
    pageNumber: 1,
    getViewport: () => ({ width: 100, height: 10_000, convertToViewportPoint: (x: number, y: number) => [x, y] }),
    getTextContent: async () => ({ items: [], styles: {} }),
    getOperatorList: async () => ({ fnArray: points.map(() => ops.constructPath), argsArray: points.map(box => [5, null, box]) }),
  } as unknown as PDFPageProxy;
  let serviced = false;
  const timer = setTimeout(() => { serviced = true; }, 0);
  try {
    const layout = await readPageLayout({ page, ops });
    expect(serviced).toBe(true);
    expect(layout.lines.map(({ y }) => y)).toEqual(Array.from({ length: 200 }, (_, index) => (index + 1) / 10_000));
    expect(layout.omittedLines).toBe(4000);
    const last = await readPageLayout({ page, ops, lineOffset: 4100 });
    expect(last.lines.map(({ y }) => y)).toEqual(Array.from({ length: 100 }, (_, index) => (4101 + index) / 10_000));
    expect(last.skippedLines).toBe(4100);
    expect(last).not.toHaveProperty('omittedLines');
  } finally { clearTimeout(timer); }
});

test('a later blank keeps its own printed caption across layout windows', async () => {
  const document = await PDFDocument.create();
  document.addPage([600, 800]).drawText('Date of birth: __________ Date signed: __________', { x: 60, y: 700, size: 10 });
  const layout = await createNodePdf().layout({ bytes: await document.save(), lineOffset: 1, forSigning: true });
  if (layout.kind !== 'ok') throw new Error('layout failed');
  const blanks = createBlankCache();
  blanks.remember('file', layout.value);
  const signing = { blank: blanks.read } as unknown as Parameters<typeof resolveBlank>[0];
  const line = layout.value[0]!.lines[0]!;
  expect(layout.value[0]!.lines).toHaveLength(1);
  expect(blankCaption(signing, 'file', blankId('file', 1, line))).toBe('Date signed:');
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

test('a box placed empty on a printed Date signed blank keeps that caption for later values', async () => {
  const document = await PDFDocument.create();
  document.addPage([600, 800]).drawText('Date signed: __________', { x: 60, y: 700, size: 10 });
  const layout = await createNodePdf().layout({ bytes: await document.save(), forSigning: true });
  if (layout.kind !== 'ok') throw new Error('layout failed');
  const blanks = createBlankCache();
  blanks.remember('file', layout.value);
  const signing = { blank: blanks.read } as unknown as Parameters<typeof resolveBlank>[0];
  const id = blankId('file', 1, layout.value[0]!.lines[0]!);
  const resolved = resolveBlank(signing, 'file', { blankId: id, kind: 'date', label: 'Date of birth', signer: 'Alex Tenant', required: true });
  const { initialValue: _initialValue, ...box } = resolved;
  const empty = { revision: 1, signer: null, fields: [], appearances: {} };
  const added = updatedDraft({ current: empty, change: { action: 'add', fields: [box] }, saved: null });
  const { id: fieldId, caption: _caption, blank: _blank, ...properties } = added.fields[0]!;
  const renamed = updatedDraft({ current: added, saved: null,
    change: { action: 'edit', fieldId, field: { ...properties, label: 'Birthday', y: 0.5, caption: 'Name' } } });
  expect(renamed.fields[0]?.caption).toBe('Date signed:');

  const saved = { kind: 'type', name: 'Sam Rivera', initials: 'SR', font: 'Allura' } as const;
  const at = '2026-12-22T12:00:00.000Z';
  const values = [{ fieldId, value: '2026-12-22' }];
  expect(() => planSigningBatch(renamed, saved, { values }, at)).toThrow('Only the owner');
  expect(planSigningBatch(renamed, null, { values }, at).updates.size).toBe(1);
  // A draft saved without captions still loads, and its label alone decides.
  const older = { ...renamed, fields: renamed.fields.map(({ caption: _old, ...field }) => field) };
  expect(planSigningBatch(older, saved, { values }, at).updates.size).toBe(1);
  // No tool input can set a caption.
  expect(signingField.safeParse(properties).success).toBe(true);
  expect(signingField.safeParse({ ...properties, caption: 'Name' }).success).toBe(false);
});
