import { parseHTML } from 'linkedom/worker';
import { OfficeError } from '../core/errors.js';
import type { DocSelection, DocumentContent, DocumentPatch, DocumentRead } from './types.js';
import { documentImageData } from './asset-ref.js';
import { describeMedia } from './fallbacks.js';
import { cleanDocument, fromMarkdown, legalStyle } from './transforms.js';
import { describeElements, editTable, insertElement, moveSection, removeElement, setColumns, setPage } from './elements.js';
import { isolateText, unwrap, wrapAlone } from './phrase.js';
import { captureSelection, carryFormatting, describeFormatting, textBlocks, textRange, type Preserve } from './formatting.js';

const headingSelector = 'h1,h2,h3,h4,h5,h6';

function htmlRoot(html: string) {
  const { document } = parseHTML('<html><body></body></html>');
  document.body.innerHTML = html;
  return document.body;
}

function sectionBlocks(root: HTMLElement, index: number) {
  const children = Array.from(root.children);
  const headings = children.filter((block) => block.matches(headingSelector));
  const heading = headings[index - 1];
  if (!heading) throw new OfficeError('invalid-range', headings.length
    ? `There is no section ${index}. doc.read lists ${headings.length} numbered heading sections.`
    : 'This document has no headings, so it has no numbered sections. doc.read shows its text.');
  const level = Number(heading.tagName[1]);
  const from = children.indexOf(heading);
  const end = children.findIndex((block, i) => i > from && block.matches(headingSelector) && Number(block.tagName[1]) <= level);
  return children.slice(from, end === -1 ? undefined : end);
}

export function readDocument({ html }: DocumentContent, selection?: DocSelection): DocumentRead {
  const root = htmlRoot(html);
  describeMedia(root);
  const text = Array.from(root.children).map((block) => block.textContent).join('\n\n') || root.textContent || '';
  const sections = Array.from(root.children).filter((block) => block.matches(headingSelector))
    .map((block, i) => ({ section: i + 1, heading: block.textContent ?? '', level: Number(block.tagName[1]) }));
  return { text, truncated: false, sections, selection: selection?.text };
}

/** Formatting and pictures for doc.read, optionally for one numbered section. */
export function readFormatting({ html }: DocumentContent, section?: number) {
  const root = htmlRoot(html);
  const elements = describeElements(root);
  return { ...describeFormatting(root, section), ...(Object.keys(elements).length && { elements }) };
}

function fragment(root: HTMLElement, markdown: string) {
  const template = root.ownerDocument!.createElement('template');
  template.innerHTML = fromMarkdown(markdown);
  return template.content;
}

function outerTables(root: ParentNode) {
  return Array.from(root.querySelectorAll('table')).filter(table => !table.parentElement?.closest('table'));
}

/** Detach outer tables so their cells do not take part in prose formatting. */
function detachTables(block: Element) {
  const tables = block.matches('table') ? [block] : outerTables(block);
  tables.forEach(table => table.remove());
  return tables;
}

function tableContents(table: Element) {
  // Markdown and the editor wrap the same cell text differently. Keep the row and cell boundaries.
  const rows = Array.from(table.querySelectorAll('tr')).filter(row => row.closest('table') === table)
    .map(row => Array.from(row.children, cell => (cell.textContent ?? '').replace(/\s+/gu, ' ').trim()));
  return { table, cells: JSON.stringify(rows), firstRow: rows[0]?.some(Boolean) ? JSON.stringify(rows[0]) : '' };
}

type TableContents = ReturnType<typeof tableContents>;

function unmatchedTables(tables: TableContents[], supplied: TableContents[], key: 'cells' | 'firstRow') {
  const copies = new Map<string, number>();
  for (const table of supplied) {
    const value = table[key];
    copies.set(value, (copies.get(value) ?? 0) + 1);
  }
  return tables.filter(table => {
    const value = table[key];
    const count = copies.get(value) ?? 0;
    // Blank first rows cannot identify an edited table. Consume each other match only once.
    if (!value || !count) return true;
    copies.set(value, count - 1);
    return false;
  });
}

function restoreTables(content: DocumentFragment, tables: Element[]) {
  const original = tables.map(tableContents);
  const supplied = outerTables(content).map(tableContents);
  // Match unchanged cells first, then use the first row to recognize edits when some tables were omitted.
  const originalEdits = unmatchedTables(original, supplied, 'cells');
  const suppliedEdits = unmatchedTables(supplied, original, 'cells');
  const omitted = unmatchedTables(originalEdits, suppliedEdits, 'firstRow');
  const replacements = unmatchedTables(suppliedEdits, originalEdits, 'firstRow');
  // Markdown has no table IDs. Pair remaining replacements in section order and restore the surplus originals.
  for (const { table } of omitted.slice(replacements.length)) content.append(table);
}

function replaceSection(root: HTMLElement, patch: Extract<DocumentPatch, { op: 'doc.replace_section' }>,
  content: DocumentFragment, report: Preserve['report']) {
  const [heading, ...blocks] = sectionBlocks(root, patch.section);
  const tables = blocks.flatMap(detachTables);
  const prose = blocks.filter(block => block.parentNode);
  const newHeading = content.firstElementChild?.matches(headingSelector);
  carryFormatting(newHeading ? [heading!, ...prose] : prose, content, { keep: patch.keepFormatting !== false, report });
  // A rewrite that leaves a table out keeps it, unless the caller asks for the table to go.
  if (!patch.removeTables) restoreTables(content, tables);
  if (newHeading) heading!.replaceWith(content);
  else heading!.after(content);
  for (const block of prose) block.remove();
}

function insert(root: HTMLElement, patch: Extract<DocumentPatch, { op: 'doc.insert' | 'doc.replace_section' }>, report: Preserve['report']) {
  const content = fragment(root, patch.markdown);
  if (!content.childNodes.length) throw new OfficeError('invalid-range', 'Supply document text.');
  if (patch.op === 'doc.replace_section') return replaceSection(root, patch, content, report);
  if (patch.afterSection === undefined) root.append(content);
  else if (patch.afterSection === 0) root.prepend(content);
  else sectionBlocks(root, patch.afterSection).at(-1)?.after(content);
}

function namedSection(root: HTMLElement, name: string) {
  const sections = readDocument({ kind: 'Document', html: root.innerHTML }).sections;
  const matches = sections.filter(section => section.heading.trim() === name.trim());
  if (matches.length !== 1) throw new OfficeError('invalid-range', 'Choose a unique document section heading or use its section number.');
  return matches[0]!.section;
}

function insertImage(root: HTMLElement, patch: Extract<DocumentPatch, { op: 'doc.insert_image' }>) {
  const image = root.ownerDocument.createElement('img');
  image.setAttribute('src', documentImageData(patch.bytes));
  image.setAttribute('alt', patch.alt ?? '');
  const section = patch.afterSection;
  if (section === undefined) root.append(image);
  // Zero addresses the space before the first block, even without a heading.
  else if (section === 0) root.prepend(image);
  else sectionBlocks(root, typeof section === 'number' ? section : namedSection(root, section)).at(-1)?.after(image);
}

function locateText(block: Element, expected: string) {
  const content = block.textContent ?? '';
  const start = content.indexOf(expected);
  if (start < 0) return [];
  const end = start + expected.length;
  if (content.includes(expected, start + 1)) throw new OfficeError('invalid-range', 'The selection matches more than one location.');
  return [{ block, start, slices: textRange(block, start, end) }];
}

function insertionAnchor(first: Text, last: Text): Node {
  let anchor: Node = first;
  // A DOM range spanning marks collapses after the start branch of its common ancestor.
  while (anchor.parentNode && !anchor.parentNode.contains(last)) anchor = anchor.parentNode;
  return anchor;
}

type SiblingDirection = 'nextSibling' | 'previousSibling';

function removeSiblings(node: Node, boundary: Node | null, direction: SiblingDirection) {
  let sibling = node[direction];
  while (sibling && sibling !== boundary) {
    const next = sibling[direction];
    sibling.parentNode!.removeChild(sibling);
    sibling = next;
  }
}

// The partial start and end elements keep their marks. Fully included siblings are deleted.
function trimToAncestor(node: Node, ancestor: Node, direction: SiblingDirection) {
  for (let child = node; child !== ancestor; child = child.parentNode!) {
    removeSiblings(child, null, direction);
  }
}

function replaceRange(slices: ReturnType<typeof textRange>, replacement: readonly Node[]) {
  const first = slices[0];
  const last = slices.at(-1);
  if (!first || !last) return;
  const { text, from, to } = first;
  if (first === last) {
    const tail = text.ownerDocument!.createTextNode(text.data.slice(to));
    text.data = text.data.slice(0, from);
    text.after(...replacement, tail);
    return;
  }
  const anchor = insertionAnchor(text, last.text);
  const end = insertionAnchor(last.text, text);
  text.data = text.data.slice(0, from);
  last.text.data = last.text.data.slice(last.to);
  trimToAncestor(text, anchor, 'nextSibling');
  trimToAncestor(last.text, end, 'previousSibling');
  removeSiblings(anchor, end, 'nextSibling');
  const frag = text.ownerDocument!.createDocumentFragment();
  frag.append(...replacement);
  anchor.parentNode!.insertBefore(frag, anchor.nextSibling);
}

function rewrite(root: HTMLElement, patch: Extract<DocumentPatch, { op: 'doc.rewrite_selection' }>, report: Preserve['report'], selection?: DocSelection) {
  const { expected, markdown } = patch;
  // The editor's positions are opaque here. Require a noncollapsed selection and exact text.
  if (!selection?.text || selection.from >= selection.to) {
    throw new OfficeError('invalid-range', 'Select text in the editor before rewriting it.');
  }
  if (selection.text !== expected) {
    throw new OfficeError('invalid-range', 'Expected text must match the current selection exactly.');
  }
  const matches = Array.from(root.querySelectorAll('p,h1,h2,h3,h4,h5,h6,pre')).flatMap((block) => locateText(block, expected));
  if (matches.length !== 1) throw new OfficeError('invalid-range', 'Select text that occurs once in a single paragraph or heading.');
  const content = fragment(root, markdown);
  const elements = Array.from(content.children);
  if (elements.length !== 1 || elements[0]!.tagName !== 'P') throw new OfficeError('invalid-range', 'Use a single Markdown paragraph for the selection.');
  const { block, start, slices } = matches[0]!;
  const restore = captureSelection(block, start, start + expected.length);
  const replacement = Array.from(elements[0]!.childNodes);
  replaceRange(slices, replacement);
  restore(replacement, { keep: patch.keepFormatting !== false, report });
  dropEmptyMarks(block);
}

// Literal find and replace inside each text block, like the editor's own Find; a match may span bold or italic runs.

function blockMatches(block: Element, find: string) {
  const content = block.textContent ?? '';
  const starts: number[] = [];
  for (let at = content.indexOf(find); at >= 0; at = content.indexOf(find, at + find.length)) starts.push(at);
  return starts;
}

function chooseMatches<T>(found: T[], occurrence: 'all' | number) {
  if (!found.length) throw new OfficeError('invalid-range', 'The text was not found. Copy it exactly from doc.read, including spaces.');
  if (occurrence === 'all') return found;
  const match = found[occurrence - 1];
  if (!match) throw new OfficeError('invalid-range', `The text occurs ${found.length} time(s); choose an occurrence from 1 to ${found.length}, or "all".`);
  return [match];
}

function dropEmptyMarks(block: Element) {
  for (const mark of block.querySelectorAll('strong,b,em,i,u,s,span:not([data-library-image],[data-document-comment],[data-type]),code')) {
    if (!mark.textContent && !mark.querySelector('img,br')) mark.remove();
  }
}

function replaceText(root: HTMLElement, { find, replace, occurrence = 'all' }: Extract<DocumentPatch, { op: 'doc.replace_text' }>) {
  // An empty search would never advance the literal match loop.
  if (!find) throw new OfficeError('invalid-data', 'Supply text to find.');
  const blocks = Array.from(root.querySelectorAll(textBlocks)).filter((block) => !block.querySelector(textBlocks));
  const found = blocks.flatMap((block) => blockMatches(block, find).map((start) => ({ block, start })));
  // Replace from the end so earlier offsets in the same block stay valid.
  for (const { block, start } of chooseMatches(found, occurrence).reverse()) {
    const replacement = replace ? [root.ownerDocument!.createTextNode(replace)] : [];
    replaceRange(textRange(block, start, start + find.length), replacement);
    // A match that spans a bold or italic run leaves that run empty.
    dropEmptyMarks(block);
  }
}

// A footnote is also a superscript element, so it is never treated as superscript formatting.
const equivalents: Record<string, string> = { strong: 'strong,b', em: 'em,i', s: 's,strike,del', sup: 'sup:not([data-footnote])' };

function markText(root: HTMLElement, block: Element, tag: string, enabled: boolean | undefined) {
  const equivalent = equivalents[tag] ?? tag;
  if (enabled === false) {
    for (const mark of block.querySelectorAll(equivalent)) mark.replaceWith(...mark.childNodes);
  } else if (enabled) {
    for (const node of unmarkedText(block, equivalent)) {
      const mark = root.ownerDocument!.createElement(tag);
      node.replaceWith(mark);
      mark.append(node);
    }
  }
}

function unmarkedText(block: Element, selector?: string) {
  const walker = block.ownerDocument.createTreeWalker(block, 4);
  const text: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.trim() && !(selector && node.parentElement?.closest(selector))) text.push(node as Text);
  }
  return text;
}

// One span carries every typeface style: the editor's typeface mark cannot nest, so an inner span drops the outer styles.
function setTypeface(block: Element, property: string, value: string) {
  if (value === 'none') {
    for (const span of block.querySelectorAll<HTMLElement>('span[style]')) span.style.removeProperty(property);
    return;
  }
  for (const node of unmarkedText(block)) {
    let span = node.parentElement?.closest<HTMLElement>('span[style]');
    if (!span) {
      span = block.ownerDocument.createElement('span');
      node.replaceWith(span);
      span.append(node);
    }
    span.style.setProperty(property, value);
  }
}

function highlight(block: Element, color: string) {
  for (const mark of block.querySelectorAll('mark')) mark.replaceWith(...mark.childNodes);
  if (color === 'none') return;
  for (const node of unmarkedText(block)) {
    const mark = block.ownerDocument.createElement('mark');
    mark.setAttribute('style', `background-color: ${color}`);
    node.replaceWith(mark);
    mark.append(node);
  }
}

function setParagraphs(block: Element, property: string, value: string) {
  const paragraph = 'p,h1,h2,h3,h4,h5,h6';
  const children = Array.from(block.querySelectorAll<HTMLElement>(paragraph));
  if (block.matches(paragraph)) children.unshift(block as HTMLElement);
  for (const child of children) child.style.setProperty(property, value);
}

const styles = { font: 'font-family', size: 'font-size', color: 'color', highlight: 'background-color',
  spacing: 'line-height', align: 'text-align' } as const;

/** Cleaning strips a value it does not allow, which would report success for a change that never happened. */
function checkStyles(patch: Extract<DocumentPatch, { op: 'doc.format' }>) {
  for (const [field, property] of Object.entries(styles)) {
    const value = patch[field as keyof typeof styles];
    const reset = value === 'none' && (field === 'color' || field === 'highlight');
    if (value && !reset && !legalStyle[property].some((allowed) => allowed.test(value))) {
      throw new OfficeError('invalid-data', `Documents do not allow the ${field} "${value}".`);
    }
  }
}

const marks = { bold: 'strong', italic: 'em', underline: 'u', strikethrough: 's', superscript: 'sup', subscript: 'sub', code: 'code' } as const;

/** Superscript and subscript exclude each other, as they do in the editor. */
function formatMarks(root: HTMLElement, block: Element, patch: Extract<DocumentPatch, { op: 'doc.format' }>) {
  if (patch.superscript) markText(root, block, 'sub', false);
  if (patch.subscript) markText(root, block, 'sup', false);
  for (const [field, tag] of Object.entries(marks)) markText(root, block, tag, patch[field as keyof typeof marks]);
}

const formattingMarks = 'strong,b,em,i,u,s,strike,del,sub,sup:not([data-footnote]),code:not([class]),mark,a,'
  + 'span[style]:not([data-library-image],[data-document-comment],[data-type])';

function clearMarks(block: Element) {
  for (const mark of Array.from(block.querySelectorAll(formattingMarks))) unwrap(mark);
}

const paragraphs = 'p,h1,h2,h3,h4,h5,h6';

function paragraphsIn(block: Element) {
  return [...(block.matches(paragraphs) ? [block as HTMLElement] : []), ...block.querySelectorAll<HTMLElement>(paragraphs)];
}

function clearParagraphs(block: Element) {
  for (const paragraph of paragraphsIn(block)) {
    paragraph.removeAttribute('style');
    paragraph.removeAttribute('data-paragraph-style');
  }
}

function setTypefaces(block: Element, patch: Extract<DocumentPatch, { op: 'doc.format' }>) {
  if (patch.font) setTypeface(block, 'font-family', patch.font);
  if (patch.size) setTypeface(block, 'font-size', patch.size);
  if (patch.color) setTypeface(block, 'color', patch.color);
  if (patch.highlight) highlight(block, patch.highlight);
}

function setLink(block: Element, link: string | undefined) {
  if (link === undefined) return;
  for (const anchor of Array.from(block.querySelectorAll('a'))) unwrap(anchor);
  if (link === 'none') return;
  for (const node of unmarkedText(block)) {
    const anchor = block.ownerDocument.createElement('a');
    anchor.setAttribute('href', link);
    node.replaceWith(anchor);
    anchor.append(node);
  }
}

/** Formatting that belongs to characters, so it can apply to a phrase. */
function formatCharacters(root: HTMLElement, block: Element, patch: Extract<DocumentPatch, { op: 'doc.format' }>) {
  if (patch.clear) clearMarks(block);
  formatMarks(root, block, patch);
  setTypefaces(block, patch);
  setLink(block, patch.link);
}

function retag(element: HTMLElement, tag: string) {
  if (element.tagName.toLowerCase() === tag) return element;
  const next = element.ownerDocument.createElement(tag);
  for (const { name, value } of Array.from(element.attributes)) next.setAttribute(name, value);
  next.append(...element.childNodes);
  element.replaceWith(next);
  return next;
}

/** Paragraphs inside lists and cells stay paragraphs; only free-standing ones become headings. */
function setParagraphStyle(paragraph: HTMLElement, patch: Extract<DocumentPatch, { op: 'doc.format' }>) {
  if (patch.paragraphStyle === 'normal') paragraph.removeAttribute('data-paragraph-style');
  else if (patch.paragraphStyle) paragraph.setAttribute('data-paragraph-style', patch.paragraphStyle);
  if (patch.indent !== undefined) {
    if (patch.indent) paragraph.style.setProperty('margin-inline-start', `${patch.indent * 24}px`);
    else paragraph.style.removeProperty('margin-inline-start');
  }
  if (patch.heading !== undefined && !paragraph.closest('li,td,th')) retag(paragraph, patch.heading ? `h${patch.heading}` : 'p');
}

function formatParagraphs(block: Element, patch: Extract<DocumentPatch, { op: 'doc.format' }>) {
  if (patch.align) setParagraphs(block, 'text-align', patch.align);
  if (patch.spacing) setParagraphs(block, 'line-height', patch.spacing);
  for (const paragraph of paragraphsIn(block)) setParagraphStyle(paragraph, patch);
}

/** The text nodes of each match of `find`, split so they hold exactly the phrase. */
function phraseMatches(root: HTMLElement, find: string, occurrence: 'all' | number) {
  if (!find) throw new OfficeError('invalid-data', 'Supply text to find.');
  const blocks = Array.from(root.querySelectorAll(textBlocks)).filter((block) => !block.querySelector(textBlocks));
  const found = blocks.flatMap((block) => blockMatches(block, find).map((start) => ({ block, start })));
  // Split from the end so earlier offsets in the same block stay valid.
  return chooseMatches(found, occurrence).reverse().map(({ block, start }) => ({ block,
    nodes: textRange(block, start, start + find.length).reverse().map(isolateText).reverse() })).reverse();
}

const paragraphFields = ['align', 'spacing', 'heading', 'paragraphStyle', 'indent'] as const;

function formatPhrase(root: HTMLElement, patch: Extract<DocumentPatch, { op: 'doc.format' }>) {
  for (const { block, nodes } of phraseMatches(root, patch.find!, patch.occurrence ?? 'all')) {
    for (const node of nodes) {
      const holder = wrapAlone(node, block);
      formatCharacters(root, holder, patch);
      unwrap(holder);
    }
    if (paragraphFields.some(field => patch[field] !== undefined)) formatParagraphs(block, patch);
    dropEmptyMarks(block);
  }
}

function format(root: HTMLElement, patch: Extract<DocumentPatch, { op: 'doc.format' }>) {
  checkStyles(patch);
  if (patch.link !== undefined && patch.link !== 'none' && !/^(?:https?:\/\/|mailto:)\S+$/iu.test(patch.link)) {
    throw new OfficeError('invalid-data', 'Links must start with http://, https:// or mailto:, or be none.');
  }
  if (patch.find !== undefined) return formatPhrase(root, patch);
  // Zero is reserved for prepending with doc.insert. Formatting uses numbered sections.
  const blocks = patch.section === undefined ? Array.from(root.children) : sectionBlocks(root, patch.section);
  for (const block of blocks) {
    if (patch.clear) clearParagraphs(block);
    formatCharacters(root, block, patch);
    formatParagraphs(block, patch);
  }
  if (patch.columns) setColumns(root, patch.section, patch.columns, sectionBlocks);
}

type StructurePatch = Extract<DocumentPatch, { op: 'doc.page' | 'doc.insert_element' | 'doc.remove_element' | 'doc.edit_table' | 'doc.move_section' }>;

function restructure(root: HTMLElement, patch: StructurePatch) {
  const locate = (body: HTMLElement, find: string, occurrence: number | undefined) => phraseMatches(body, find, occurrence ?? 1)[0]!.nodes;
  switch (patch.op) {
    case 'doc.page': return setPage(root, patch);
    case 'doc.insert_element': return insertElement(root, patch, sectionBlocks, locate);
    case 'doc.remove_element': return removeElement(root, patch);
    case 'doc.edit_table': return editTable(root, patch);
    case 'doc.move_section': return moveSection(root, patch, sectionBlocks);
  }
}

/** `report` receives each piece of formatting or content a section or selection rewrite could not keep. */
export function patchDocument(
  content: DocumentContent, patch: DocumentPatch, selection?: DocSelection, report: Preserve['report'] = () => {},
): DocumentContent {
  if (patch.op === 'doc.edit') return { ...content, html: cleanDocument(patch.html) };
  const root = htmlRoot(content.html);
  switch (patch.op) {
    case 'doc.insert_image': insertImage(root, patch); break;
    case 'doc.insert':
    case 'doc.replace_section': insert(root, patch, report); break;
    case 'doc.rewrite_selection': rewrite(root, patch, report, selection); break;
    case 'doc.replace_text': replaceText(root, patch); break;
    case 'doc.format': format(root, patch); break;
    default: restructure(root, patch); break;
  }
  return { ...content, html: cleanDocument(root.innerHTML) };
}
