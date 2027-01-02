import ExcelJS from 'exceljs';
import { fromBufferPromise } from 'yauzl';
import { formatPoints, parsePoint } from './references.js';

/** ExcelJS builds one object per cell a validation rule covers, so a rule over whole columns is not expanded. */
const validationCellLimit = 100_000;

const worksheetPart = /^xl\/worksheets\/[^/]+\.xml$/u;

function rangeCellCount(range: string) {
  const [first = '', last = first] = range.split(':');
  const start = parsePoint(first);
  const end = parsePoint(last);
  return (Math.abs((end.row ?? 1_048_575) - (start.row ?? 0)) + 1) * (Math.abs((end.column ?? 16_383) - (start.column ?? 0)) + 1);
}

/** The cells covered by every validation rule in one worksheet's XML. */
function listedCells(xml: string) {
  let total = 0;
  for (const [, list] of xml.matchAll(/<(?:\w+:)?dataValidation\b[^>]*?\bsqref="([^"]*)"/gu)) {
    for (const range of list!.split(/\s+/u)) total += rangeCellCount(range);
  }
  return total;
}

async function validationCells({ bytes }: { bytes: Uint8Array }) {
  const zip = await fromBufferPromise(Buffer.from(bytes), { lazyEntries: true, autoClose: false });
  let total = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      if (!worksheetPart.test(entry.fileName)) continue;
      const chunks: Buffer[] = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk as Buffer);
      total += listedCells(Buffer.concat(chunks).toString('utf8'));
    }
  } finally {
    zip.close();
  }
  return total;
}

/** Whether a worksheet's validation rules cover too many cells for ExcelJS to expand. */
export async function hasLargeValidations({ bytes }: { bytes: Uint8Array }) {
  return await validationCells({ bytes }) > validationCellLimit;
}

const ruleRange = /(<(?:\w+:)?dataValidation\b[^>]*?\bsqref=")([^"]*)"/gu;
const placeholder = 'jini-validation-';

/** One range as ExcelJS writes it back: top-left and bottom-right cells, without `$` marks. */
function modelAddress(range: string) {
  const [first, last] = range.split(':').map(parsePoint);
  const corner = ({ row, column }: ReturnType<typeof parsePoint>) => formatPoints([{ row, column, rowMark: '', columnMark: '' }]);
  if (!first || !last) return first ? corner(first) : range;
  const rows = [first.row ?? 0, last.row ?? 1_048_575].sort((a, b) => a - b);
  const columns = [first.column ?? 0, last.column ?? 16_383].sort((a, b) => a - b);
  return [0, 1].map(index => formatPoints([{ row: rows[index], column: columns[index], rowMark: '', columnMark: '' }])).join(':');
}

/**
 * Load every part a save has to write back. ExcelJS expands a rule to one entry per cell while it reads,
 * but it writes a rule keyed by its whole range just as well. So the ranges of a large rule set are
 * swapped for short names before loading and put back after it: nothing is expanded and no rule is lost.
 */
export async function loadWholeWorkbook({ bytes }: { bytes: Uint8Array }) {
  const workbook = new ExcelJS.Workbook();
  if (!await hasLargeValidations({ bytes })) {
    await workbook.xlsx.load(new Uint8Array(bytes).buffer);
    return workbook;
  }
  const ranges: string[] = [];
  const { default: JSZip } = await import('jszip');
  const archive = await JSZip.loadAsync(bytes);
  for (const entry of Object.values(archive.files)) {
    if (!worksheetPart.test(entry.name)) continue;
    const xml = await entry.async('string');
    archive.file(entry.name, xml.replace(ruleRange, (_rule, start: string, list: string) => `${start}${placeholder}${ranges.push(list) - 1}"`));
  }
  await workbook.xlsx.load(await archive.generateAsync({ type: 'arraybuffer' }));
  for (const sheet of workbook.worksheets) restoreRanges(sheet, ranges);
  return workbook;
}

function restoreRanges(sheet: ExcelJS.Worksheet, ranges: readonly string[]) {
  // ExcelJS keeps the rules in a model that its types leave out.
  const validations = (sheet as unknown as { dataValidations: { model: Record<string, unknown> } }).dataValidations;
  validations.model = Object.fromEntries(Object.entries(validations.model).flatMap(([key, rule]) =>
    ranges[Number(key.slice(placeholder.length))]!.trim().split(/\s+/u).map(range => [modelAddress(range), rule])));
}
