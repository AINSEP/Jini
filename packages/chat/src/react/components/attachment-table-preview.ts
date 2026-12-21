import Papa from 'papaparse';
import type { AttachmentTextPreview } from './AttachmentPreviewModal.hooks.js';

const MAX_DATA_ROWS = 200;
// A short input can still hold thousands of empty cells, each requiring a DOM node.
const MAX_CELLS = 10_000;

type AttachmentTablePreview =
  | { kind: 'table'; header: string[]; rows: string[][]; limited: boolean }
  | { kind: 'malformed' | 'wide-header' };

export function readAttachmentTable(name: string, preview: AttachmentTextPreview): AttachmentTablePreview | undefined {
  const extension = /\.(csv|tsv)$/i.exec(name)?.[0].toLowerCase();
  if (extension === undefined) return undefined;
  const delimiter = extension === '.csv' ? ',' : '\t';

  const content = preview.content.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let cells = 0;
  let limited = false;
  let malformed = false;

  Papa.parse<string[]>(content, {
    delimiter,
    skipEmptyLines: true,
    step({ data, errors, meta }, parser) {
      // The character cap can split a field or record. Omit that fragment from the table.
      if (preview.truncated && meta.cursor >= content.length && (errors.length || !content.endsWith(meta.linebreak))) {
        parser.abort();
        return;
      }
      // An invalid record inside the preview needs the exact text for inspection.
      if (errors.length) {
        malformed = true;
        parser.abort();
        return;
      }
      // Look one record ahead so a file that exactly fits the limit gets no truncation note.
      if (records.length > MAX_DATA_ROWS || cells + data.length > MAX_CELLS) {
        limited = true;
        parser.abort();
        return;
      }
      cells += data.length;
      records.push(data);
    },
  });

  if (malformed) return { kind: 'malformed' };
  const [header, ...rows] = records;
  // With no complete header, fall back to showing the source including any partial record.
  if (!header) return limited ? { kind: 'wide-header' } : undefined;
  return { kind: 'table', header, rows, limited };
}
