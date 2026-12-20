import { expect, it } from 'vitest';
import { fromMarkdown, patchDocument, readDocument, toMarkdown } from '../src/docs.js';
import type { DocRef, DocSelection, DocumentContent, DocumentPatch } from '../src/docs.js';
import { createMemoryUnitOfWork } from '../src/testing.js';

type FixtureRow = { draft: DocumentContent; accepted: DocumentContent; acceptedRevision: number; pending: number };

it('replays section edits, review, stale selection and undo against saved revisions', async () => {
  const ref = 'dispatch-proof' as DocRef;
  const initial: DocumentContent = { kind: 'Document', html: fromMarkdown('## Dispatch\n\nMail the green proof.\n\n## Archive\n\nKeep the red proof.') };
  const { store } = createMemoryUnitOfWork<{ doc: FixtureRow }>();
  const docs = store('doc');
  await docs.transact(tx => tx.create(ref, { draft: initial, accepted: initial, acceptedRevision: 1, pending: 0 }));

  const suggest = (revision: number, patch: DocumentPatch, captured?: { revision: number; selection: DocSelection }) =>
    docs.transact(async tx => {
      const current = (await tx.read(ref))!;
      const selected = captured?.revision === current.revision ? captured.selection : undefined;
      const draft = patchDocument(current.row.draft, patch, selected);
      const revised = await tx.compareAndSwap(ref, revision, { ...current.row, draft, pending: current.row.pending + 1 });
      await tx.appendHistory(ref, { revision: revised.revision, snapshot: current.row });
      return revised;
    });

  const section = await suggest(1, { op: 'doc.replace_section', section: 1, markdown: 'Ship the green proof.' });
  expect(section.row.draft.html).toMatch(/<h2>Dispatch<\/h2>\s*<p>Ship the green proof\.<\/p>/u);
  const text = 'Ship the green proof.';
  const captured = { revision: section.revision, selection: { from: 11, to: 11 + text.length, text } };
  expect(readDocument(section.row.draft, captured.selection).selection).toBe(text);
  const rewrite = { op: 'doc.rewrite_selection', expected: text, markdown: 'Courier the green proof.' } as const;
  await expect(suggest(2, rewrite, { ...captured, revision: 1 })).rejects.toMatchObject({ code: 'invalid-range' });
  const rewritten = await suggest(2, rewrite, captured);
  expect(rewritten.row.draft.html).toContain('Courier the green proof.');
  expect(rewritten.row.draft.html).not.toContain('Ship the green proof.');
  expect(rewritten.row).toMatchObject({ accepted: initial, acceptedRevision: 1, pending: 2 });

  const format = { op: 'doc.format', section: 1, bold: true } as const;
  await expect(suggest(2, format)).rejects.toMatchObject({ code: 'stale-revision' });
  const formatted = await suggest(3, format);
  expect(formatted.row.draft.html).toContain('<strong>Courier the green proof.</strong>');
  expect(formatted.row.draft.html).toContain('<p>Keep the red proof.</p>');
  expect(formatted.row.pending).toBe(3);

  const undone = await docs.transact(async tx => {
    const history = await tx.readHistory(ref);
    expect(history.map(entry => entry.revision)).toEqual([2, 3, 4]);
    return tx.compareAndSwap(ref, formatted.revision, history.at(-1)!.snapshot as FixtureRow);
  });
  expect(undone.row).toEqual(rewritten.row);
  const accepted = await docs.transact(tx => tx.compareAndSwap(ref, undone.revision, {
    ...undone.row, accepted: undone.row.draft, acceptedRevision: undone.revision + 1, pending: 0,
  }));
  expect(accepted.row.acceptedRevision).toBe(accepted.revision);
  const markdown = toMarkdown(accepted.row.accepted.html);
  expect(markdown).toMatch(/## Dispatch\s+Courier the green proof\.\s+## Archive\s+Keep the red proof\./u);
  expect(markdown).not.toMatch(/Mail the green proof|Ship the green proof/u);
});
