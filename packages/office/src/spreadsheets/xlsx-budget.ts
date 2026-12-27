import { fromBufferPromise, type Entry, type ZipFile } from 'yauzl';
import { checkLimit, type SheetLimits } from './limits.js';

async function entryText(zip: ZipFile, entry: Entry) {
  const stream = await zip.openReadStreamPromise(entry);
  const chunks: Buffer[] = [];
  // Decode the complete XML part so multibyte attributes can span ZIP stream chunks.
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function attribute(tag: string, name: string) {
  return new RegExp(String.raw`\b${name}\s*=\s*(["'])(.*?)\1`, 'u').exec(tag)?.[2];
}

const chartPartTypes: ReadonlySet<string> = new Set([
  'application/vnd.ms-office.chartex+xml',
  'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
]);

function chartPaths(types: string) {
  const paths = new Set<string>();
  for (const [tag] of types.matchAll(/<(?:[\w.-]+:)?Override\b[^>]*>/gu)) {
    const type = attribute(tag, 'ContentType');
    const part = attribute(tag, 'PartName');
    // Chart parts can use other filenames. Style and color parts are separate content types.
    if (part && type && chartPartTypes.has(type)) {
      paths.add(part.replace(/^\//u, ''));
    }
  }
  return paths;
}

function chartRowBudget(xml: string, limits: SheetLimits) {
  for (const [tag] of xml.matchAll(/<(?:[\w.-]+:)?(?:ptCount|lvl)\b[^>]*>/gu)) {
    checkLimit(limits, 'chartRows', Number(attribute(tag, 'val') ?? attribute(tag, 'ptCount') ?? 0));
  }
  // A series can reference more worksheet rows than it has cached points.
  for (const [, formula] of xml.matchAll(/<(?:[\w.-]+:)?f\b[^>]*>([^<]*)<\//gu)) {
    checkChartReferences(formula!, limits);
  }
}

function checkChartReferences(formula: string, limits: SheetLimits) {
  for (const [, first, last = first] of formula.matchAll(/!\$?(?:[A-Z]{1,3}\$?)?(\d+)(?::\$?(?:[A-Z]{1,3}\$?)?(\d+))?(?=[\s,);]|$)/giu)) {
    checkLimit(limits, 'chartRows', Math.abs(Number(last) - Number(first)) + 1);
  }
  // An uncached whole-column reference can cover every Excel row.
  if (/!\$?[A-Z]{1,3}:\$?[A-Z]{1,3}(?=[\s,);]|$)/iu.test(formula)) {
    checkLimit(limits, 'chartRows', 1_048_576);
  }
}

async function checkCharts(zip: ZipFile, entries: Map<string, Entry>, limits: SheetLimits) {
  const manifest = entries.get('[Content_Types].xml');
  if (!manifest) return;
  const charts = chartPaths(await entryText(zip, manifest));
  checkLimit(limits, 'charts', charts.size);
  if (limits.chartRows === undefined) return;
  for (const name of charts) {
    const chart = entries.get(name);
    if (chart) chartRowBudget(await entryText(zip, chart), limits);
  }
}

export async function checkXlsxBudget(bytes: Uint8Array, limits: SheetLimits) {
  checkLimit(limits, 'fileBytes', bytes.byteLength);
  const chartLimits = limits.charts !== undefined || limits.chartRows !== undefined;
  // Let the file processor use its existing preflight when no extra archive checks are requested.
  if (limits.zipEntries === undefined && limits.expandedZipBytes === undefined && !chartLimits) return;
  const zip = await fromBufferPromise(Buffer.from(bytes), { lazyEntries: true, autoClose: false });
  try {
    checkLimit(limits, 'zipEntries', zip.entryCount);
    let expanded = 0;
    const entries = new Map<string, Entry>();
    for await (const entry of zip.eachEntry()) {
      expanded += entry.uncompressedSize;
      checkLimit(limits, 'expandedZipBytes', expanded);
      if (chartLimits) entries.set(entry.fileName, entry);
    }
    // Chart XML is read only after checking the archive totals, before either workbook parser expands it.
    if (chartLimits) await checkCharts(zip, entries, limits);
  } finally {
    zip.close();
  }
}
