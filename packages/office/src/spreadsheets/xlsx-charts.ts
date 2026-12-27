import type JSZipType from 'jszip';
import type { SheetChart, SheetChartStyle } from './model.js';
import type { SheetCell, Worksheet } from './ports.js';
import { columnName } from './merges.js';
import { parsePoint } from './references.js';

/** ExcelJS writes no charts, so their parts are added to the finished file. */

const chartColumns = 8;
const chartRows = 15;
const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const namespaces = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
  + `xmlns:r="${relationships}"`;
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

type Series = { name?: { ref: string; text: string }; labels: string[]; labelRef: string; values: (number | null)[]; valueRef: string };

function numeric(value: SheetCell['value'] | undefined) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** One series per column after the first. A first row of text above the numbers names the series. */
function chartSeries(tab: Worksheet, range: string): Series[] {
  const [start, end] = range.split(':').map(parsePoint);
  const top = start!.row!;
  const left = start!.column!;
  const bottom = (end ?? start)!.row!;
  const right = (end ?? start)!.column!;
  const cells = new Map(tab.cells.map(cell => [`${cell.row}:${cell.column}`, cell.value]));
  const columns = Array.from({ length: right - left }, (_, index) => left + 1 + index);
  const headed = bottom > top && columns.every(column => numeric(cells.get(`${top}:${column}`)) === null);
  const first = headed ? top + 1 : top;
  const rows = Array.from({ length: bottom - first + 1 }, (_, index) => first + index);
  const sheet = `'${tab.name.replaceAll("'", "''")}'`;
  const reference = (column: number) => `${sheet}!$${columnName(column)}$${first + 1}:$${columnName(column)}$${bottom + 1}`;
  return columns.map(column => ({
    ...(headed && { name: { ref: `${sheet}!$${columnName(column)}$${top + 1}`, text: String(cells.get(`${top}:${column}`) ?? '') } }),
    labels: rows.map(row => String(cells.get(`${row}:${left}`) ?? '')), labelRef: reference(left),
    values: rows.map(row => numeric(cells.get(`${row}:${column}`))), valueRef: reference(column),
  }));
}

const points = <T>(items: T[], body: (item: T) => string | undefined) => `<c:ptCount val="${items.length}"/>`
  + items.map((item, index) => {
    const value = body(item);
    return value === undefined ? '' : `<c:pt idx="${index}"><c:v>${value}</c:v></c:pt>`;
  }).join('');

const textData = (ref: string, items: string[]) => `<c:strRef><c:f>${escape(ref)}</c:f><c:strCache>${points(items, escape)}</c:strCache></c:strRef>`;
const numberData = (ref: string, items: (number | null)[]) => `<c:numRef><c:f>${escape(ref)}</c:f><c:numCache><c:formatCode>General</c:formatCode>`
  + `${points(items, value => value === null ? undefined : String(value))}</c:numCache></c:numRef>`;

function seriesXml(series: Series, index: number, scatter: boolean) {
  const name = series.name ? `<c:tx>${textData(series.name.ref, [series.name.text])}</c:tx>` : '';
  // A scatter plot puts numbers on both axes; text labels fall back to their positions.
  const xNumbers = series.labels.map((label, position) => numeric(label) ?? position + 1);
  const data = scatter
    ? `<c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:xVal>${numberData(series.labelRef, xNumbers)}</c:xVal><c:yVal>${numberData(series.valueRef, series.values)}</c:yVal>`
    : `<c:cat>${textData(series.labelRef, series.labels)}</c:cat><c:val>${numberData(series.valueRef, series.values)}</c:val>`;
  return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>${name}${data}</c:ser>`;
}

type Plot = { element: string; before: string; after: string; axes: 'category' | 'value' | 'none' };

const plots: Record<SheetChartStyle, Plot> = {
  bar: { element: 'barChart', before: '<c:barDir val="col"/><c:grouping val="clustered"/>', after: '', axes: 'category' },
  'stacked-bar': { element: 'barChart', before: '<c:barDir val="col"/><c:grouping val="stacked"/>', after: '<c:overlap val="100"/>', axes: 'category' },
  line: { element: 'lineChart', before: '<c:grouping val="standard"/>', after: '<c:marker val="1"/>', axes: 'category' },
  area: { element: 'areaChart', before: '<c:grouping val="standard"/>', after: '', axes: 'category' },
  pie: { element: 'pieChart', before: '<c:varyColors val="1"/>', after: '', axes: 'none' },
  donut: { element: 'doughnutChart', before: '<c:varyColors val="1"/>', after: '<c:holeSize val="50"/>', axes: 'none' },
  scatter: { element: 'scatterChart', before: '<c:scatterStyle val="lineMarker"/>', after: '', axes: 'value' },
};

const axis = (kind: 'catAx' | 'valAx', id: number, cross: number, position: string) => `<c:${kind}><c:axId val="${id}"/>`
  + `<c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${position}"/><c:crossAx val="${cross}"/></c:${kind}>`;

function axesXml(axes: Plot['axes']) {
  if (axes === 'none') return { ids: '', elements: '' };
  return { ids: '<c:axId val="1"/><c:axId val="2"/>',
    elements: axis(axes === 'category' ? 'catAx' : 'valAx', 1, 2, 'b') + axis('valAx', 2, 1, 'l') };
}

function chartXml(chart: SheetChart, tab: Worksheet) {
  const plot = plots[chart.style];
  // A pie shows one ring of slices, so only its first series is plotted.
  const all = chartSeries(tab, chart.range);
  const series = plot.element === 'pieChart' ? all.slice(0, 1) : all;
  const { ids, elements } = axesXml(plot.axes);
  const title = `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${escape(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
  const body = series.map((entry, index) => seriesXml(entry, index, chart.style === 'scatter')).join('');
  return `${header}<c:chartSpace ${namespaces}><c:chart>${title}<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>`
    + `<c:${plot.element}>${plot.before}${body}${plot.after}${ids}</c:${plot.element}>${elements}</c:plotArea>`
    + '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>';
}

function anchorXml(number: number, column: number, row: number) {
  const corner = (name: string, c: number, r: number) =>
    `<xdr:${name}><xdr:col>${c}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:${name}>`;
  return `<xdr:twoCellAnchor>${corner('from', column, row)}${corner('to', column + chartColumns, row + chartRows)}`
    + `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${1_000 + number}" name="Chart ${number}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>`
    + '<xdr:xfrm><a:off x="0" y="0" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/><a:ext cx="0" cy="0" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/></xdr:xfrm>'
    + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
    + `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${relationships}" r:id="rIdChart${number}"/>`
    + '</a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>';
}

const text = async (zip: JSZipType, path: string) => await zip.file(path)?.async('string') ?? '';

async function addRelationship(zip: JSZipType, path: string, relationship: string) {
  const existing = await text(zip, path) || `${header}<Relationships xmlns="${packageRelationships}"></Relationships>`;
  zip.file(path, existing.replace(/<Relationships([^>]*?)\/>/u, '<Relationships$1></Relationships>')
    .replace('</Relationships>', `${relationship}</Relationships>`));
}

const attributes = (element: string) => Object.fromEntries([...element.matchAll(/([\w:]+)="([^"]*)"/gu)].map(([, name, value]) => [name!, value!]));

const unescape = (value: string) => value.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/** The part that holds each worksheet, by tab name. */
async function sheetPaths(zip: JSZipType) {
  const rels = await text(zip, 'xl/_rels/workbook.xml.rels');
  const targets = new Map([...rels.matchAll(/<Relationship\b[^>]*>/gu)].map(([element]) => {
    const found = attributes(element);
    return [found['Id'], found['Target']!.replace(/^\/?(?:xl\/)?/u, 'xl/')];
  }));
  const workbook = await text(zip, 'xl/workbook.xml');
  return new Map([...workbook.matchAll(/<sheet\b[^>]*>/gu)].map(([element]) => {
    const found = attributes(element);
    return [unescape(found['name']!), targets.get(found['r:id'])!];
  }));
}

/** The worksheet's drawing part, adding one when it has none. Pictures and charts share it. */
async function drawingFor(zip: JSZipType, sheetPath: string, added: string[]) {
  const relsPath = sheetPath.replace('worksheets/', 'worksheets/_rels/') + '.rels';
  const existing = [...(await text(zip, relsPath)).matchAll(/<Relationship\b[^>]*>/gu)].map(([element]) => attributes(element))
    .find(entry => entry['Type'] === `${relationships}/drawing`);
  if (existing) return `xl/drawings/${existing['Target']!.split('/').at(-1)}`;
  let number = 1;
  while (zip.file(`xl/drawings/drawing${number}.xml`)) number++;
  const path = `xl/drawings/drawing${number}.xml`;
  zip.file(path, `${header}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"></xdr:wsDr>`);
  added.push(`<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
  await addRelationship(zip, relsPath, `<Relationship Id="rIdDrawing" Type="${relationships}/drawing" Target="../drawings/drawing${number}.xml"/>`);
  const sheet = await text(zip, sheetPath);
  // The schema fixes the order: the drawing comes before these elements.
  const at = /<(?:legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/u.exec(sheet)!.index;
  const root = sheet.includes('xmlns:r=') ? sheet : sheet.replace('<worksheet ', `<worksheet xmlns:r="${relationships}" `);
  const shift = root.length - sheet.length;
  zip.file(sheetPath, `${root.slice(0, at + shift)}<drawing r:id="rIdDrawing"/>${root.slice(at + shift)}`);
  return path;
}

async function addChartPart(zip: JSZipType, input: { number: number; chart: SheetChart; tab: Worksheet; sheetPath: string; row: number }, added: string[]) {
  const { number, chart, tab, sheetPath, row } = input;
  const drawing = await drawingFor(zip, sheetPath, added);
  const part = `xl/charts/chart${number}.xml`;
  zip.file(part, chartXml(chart, tab));
  added.push(`<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
  const column = parsePoint(chart.range.split(':').at(-1)!).column! + 2;
  zip.file(drawing, (await text(zip, drawing)).replace(/<xdr:wsDr([^>]*?)\/>/u, '<xdr:wsDr$1></xdr:wsDr>')
    .replace('</xdr:wsDr>', `${anchorXml(number, column, row)}</xdr:wsDr>`));
  await addRelationship(zip, drawing.replace('drawings/', 'drawings/_rels/') + '.rels',
    `<Relationship Id="rIdChart${number}" Type="${relationships}/chart" Target="../charts/chart${number}.xml"/>`);
}

/** The workbook with its charts beside the data they plot. */
export async function addXlsxCharts(bytes: Uint8Array, charts: readonly SheetChart[], worksheets: readonly Worksheet[]): Promise<Uint8Array> {
  if (!charts.length) return bytes;
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes);
  const paths = await sheetPaths(zip);
  const added: string[] = [];
  const below = new Map<string, number>();
  for (const [index, chart] of charts.entries()) {
    const tab = worksheets.find(sheet => sheet.name === (chart.sheet ?? worksheets[0]?.name));
    if (!tab) continue;
    const row = below.get(tab.name) ?? 0;
    below.set(tab.name, row + chartRows + 1);
    await addChartPart(zip, { number: index + 1, chart, tab, sheetPath: paths.get(tab.name)!, row }, added);
  }
  zip.file('[Content_Types].xml', (await text(zip, '[Content_Types].xml')).replace('</Types>', `${added.join('')}</Types>`));
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
