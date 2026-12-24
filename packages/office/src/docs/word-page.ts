import { DOMParser, parseHTML } from 'linkedom';
import JSZip from 'jszip';

async function xml(zip: JSZip, part: string) {
  const contents = await zip.file(part)?.async('string');
  return contents ? new DOMParser().parseFromString(contents, 'text/xml') : undefined;
}

function pageSize(element: Element | undefined) {
  const edges = [Number(element?.getAttribute('w:w')), Number(element?.getAttribute('w:h'))];
  const long = Math.max(...edges);
  if (long >= 19500) return 'legal';
  if (long >= 16400) return 'a4';
  return 'letter';
}

function pageMargin(element: Element | undefined) {
  const twips = Number(element?.getAttribute('w:top') ?? 1020);
  if (twips <= 600) return 'narrow';
  if (twips >= 1450) return 'wide';
  return 'normal';
}

function defaultRegion(section: Element, region: 'header' | 'footer') {
  const refs = Array.from(section.getElementsByTagName('w:' + region + 'Reference'));
  const reference = refs.find(element => element.getAttribute('w:type') === 'default') ?? refs[0];
  return reference?.getAttribute('r:id');
}

type XmlDocument = NonNullable<Awaited<ReturnType<typeof xml>>>;

function regionPath(relationships: XmlDocument | undefined, id: string | null | undefined) {
  if (!relationships || !id) return;
  const relationship = Array.from(relationships.getElementsByTagName('Relationship'))
    .find(element => element.getAttribute('Id') === id);
  // Read only a package-local part. External region relationships are not document content.
  if (!relationship || relationship.getAttribute('TargetMode') === 'External') return;
  const target = relationship.getAttribute('Target') ?? '';
  const path = target.startsWith('/') ? target.slice(1) : 'word/' + target;
  return path.startsWith('word/') ? path : undefined;
}

async function appendRegion(input: {
  zip: JSZip;
  section: Element;
  relationships: XmlDocument | undefined;
  output: Document;
  region: 'header' | 'footer';
}) {
  const { zip, section, relationships, output, region } = input;
  const path = regionPath(relationships, defaultRegion(section, region));
  if (!path) return;
  const source = await xml(zip, path);
  if (!source) return;
  const container = output.createElement('div');
  container.setAttribute('data-page-region', region);
  // The editor's region holds inline content only, so lines are separated by breaks rather than wrapped in
  // paragraphs. A line ends with its paragraph or at a break inside it.
  const lines = Array.from(source.querySelectorAll('p, w\\:p'), (paragraph: Element) => Array.from(
    paragraph.querySelectorAll('t, w\\:t, br, w\\:br'),
    part => /br$/iu.test(part.tagName) ? '\n' : part.textContent ?? '',
  ).join('')).join('\n').split('\n');
  const written = lines.map(line => Boolean(line.trim()));
  // Blank lines before the first and after the last line of text carry nothing.
  lines.slice(written.indexOf(true), written.lastIndexOf(true) + 1).forEach((line, index) => {
    if (index) container.append(output.createElement('br'));
    container.append(line);
  });
  output.body.append(container);
}

/** Read the page preset and repeating regions after the processor has validated the archive. */
export async function wordPage(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  const [source, relationships] = await Promise.all([xml(zip, 'word/document.xml'), xml(zip, 'word/_rels/document.xml.rels')]);
  // The editor exposes one document-wide preset and one repeating region per edge.
  const section = Array.from(source?.getElementsByTagName('w:sectPr') ?? []).at(-1);
  if (!section) return '';
  const { document: output } = parseHTML('<html><body></body></html>');
  const setup = output.createElement('div');
  const size = section.getElementsByTagName('w:pgSz')[0];
  setup.setAttribute('data-page-size', pageSize(size));
  setup.setAttribute('data-orientation', size?.getAttribute('w:orient') === 'landscape' ? 'landscape' : 'portrait');
  setup.setAttribute('data-page-margin', pageMargin(section.getElementsByTagName('w:pgMar')[0]));
  setup.setAttribute('hidden', '');
  output.body.append(setup);
  await appendRegion({ zip, section, relationships, output, region: 'header' });
  await appendRegion({ zip, section, relationships, output, region: 'footer' });
  return output.body.innerHTML;
}
