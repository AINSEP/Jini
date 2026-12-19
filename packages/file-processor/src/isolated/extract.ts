import { createFileReader, type FileAttachment, type FileContent, type FileExtractor } from '../base/index.js';

// Keep each optional parser unloaded until byte sniffing selects its format.
const extractors: FileExtractor[] = [
  {
    types: ['application/pdf'],
    extract: async (...args) => (await import('../read/pdf.js')).pdfExtractor.extract(...args),
  },
  {
    types: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    extract: async (...args) => (await import('../read/docx.js')).docxExtractor.extract(...args),
  },
  {
    types: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    extract: async (...args) => (await import('../read/xlsx.js')).xlsxExtractor.extract(...args),
  },
];

export interface IsolatedFileResult {
  readonly kind: FileContent['kind'];
  readonly text: string;
  readonly truncated: boolean;
}

type Table = Pick<Extract<FileContent, { kind: 'csv' }>, 'header' | 'rows'>;

function tableText({ header, rows }: Table): string {
  return [header, ...rows].map(row => row.join('\t')).join('\n');
}

function summarize(content: FileContent): IsolatedFileResult {
  const { kind } = content;
  // Images carry metadata only. The reader does not perform OCR.
  if (kind === 'image') return { kind, text: '', truncated: false };
  // Workbooks can be paged independently by sheet and by row.
  if (kind === 'workbook') {
    const { sheets, totalSheets = sheets.length } = content;
    const text = sheets.map(sheet => [sheet.name, tableText(sheet)].join('\n')).join('\n\n');
    return { kind, text, truncated: totalSheets > sheets.length || sheets.some(sheet => sheet.nextCursor !== undefined) };
  }
  const truncated = content.nextCursor !== undefined;
  switch (kind) {
    case 'csv': return { kind, text: tableText(content), truncated };
    case 'pages': return { kind, text: content.pages.join('\n\n'), truncated };
    case 'text': return { kind, text: content.text, truncated };
  }
}

export async function extractAttachment(file: FileAttachment) {
  // A fixed attachment id and empty roots keep host handles out of the reader.
  const reader = createFileReader({ roots: {} }, { extractors });
  const result = await reader.read({ attachmentId: 'input' }, { attachments: { resolveAttachment: () => file } });
  return result.ok ? { ok: true as const, ...summarize(result.content) } : result;
}

export type Reply = Awaited<ReturnType<typeof extractAttachment>>;
