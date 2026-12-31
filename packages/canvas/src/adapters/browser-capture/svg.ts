import { rejectInput } from '../../commands/input.js';
import type { CanvasRenderPort } from '../../ports.js';
import { snapshotImageSource } from './embedded-images.js';
import { assertSnapshotBounds, assertSnapshotElement, snapshotGeometry } from './geometry.js';
import { offlineTimeout, withOfflineDocument, type BrowserMeasureEnvironment } from './offline.js';

const SVG = 'http://www.w3.org/2000/svg';
const XHTML = 'http://www.w3.org/1999/xhtml';
const maxBytes = 8 * 1024 * 1024;
const maxNodes = 1_500;
const maxDepth = 64;
const structuralTags: ReadonlySet<string> = new Set([
  'a', 'abbr', 'address', 'article', 'aside', 'b', 'blockquote', 'br', 'caption', 'code',
  'col', 'colgroup', 'dd', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'i', 'img', 'main', 'nav', 'p', 'pre',
  's', 'section', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td',
  'tfoot', 'th', 'thead', 'tr', 'u',
]);
const metadata: ReadonlySet<string> = new Set(['style', 'link', 'meta', 'base', 'title', 'template']);
const positionProperties = ['top', 'right', 'bottom', 'left'];
// These longhands have no resource-bearing CSS grammar. CSSOM resolves variables in the source frame.
const properties = [
  'display', 'position', 'box-sizing', 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'opacity', 'z-index', 'background-color', 'color',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
  'border-collapse', 'border-spacing', 'table-layout', 'caption-side', 'empty-cells',
  'font-family', 'font-size', 'font-style', 'font-weight', 'font-stretch', 'font-variant-caps',
  'line-height', 'letter-spacing', 'word-spacing', 'text-align', 'text-indent', 'text-transform',
  'white-space', 'overflow-wrap', 'word-break', 'tab-size', 'vertical-align', 'direction', 'writing-mode',
  'text-decoration-line', 'text-decoration-style', 'text-decoration-color', 'text-decoration-thickness',
  'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis', 'order',
  'align-items', 'align-content', 'align-self', 'justify-content', 'justify-items', 'justify-self',
  'row-gap', 'column-gap', 'grid-template-columns', 'grid-template-rows', 'grid-auto-flow',
  'grid-auto-columns', 'grid-auto-rows', 'grid-template-areas', 'grid-column-start', 'grid-column-end', 'grid-row-start', 'grid-row-end',
  'object-fit', 'object-position',
];
const effects: Record<string, string> = {
  'background-image': 'none', 'background-clip': 'border-box', 'border-image-source': 'none', 'list-style-image': 'none',
  'mask-image': 'none', 'clip-path': 'none', clip: 'auto', filter: 'none', 'backdrop-filter': 'none',
  transform: 'none', translate: 'none', rotate: 'none', scale: 'none', perspective: 'none',
  'offset-path': 'none', 'mix-blend-mode': 'normal', 'background-blend-mode': 'normal',
  'box-shadow': 'none', 'text-shadow': 'none', 'outline-style': 'none',
  'text-overflow': 'clip', 'content-visibility': 'visible', 'animation-name': 'none',
  'container-type': 'normal', contain: 'none', float: 'none', clear: 'none',
  content: 'normal', visibility: 'visible', zoom: '1', 'column-count': 'auto', 'column-width': 'auto',
};

function unsupported(feature: string): never {
  return rejectInput('canvas.export.unsupported', `Cannot represent ${feature} in offline screen SVG. Use PNG.`);
}

function assertDocument(doc: Document): string {
  // A fresh snapshot never retains a live control or refresh, even inside hidden content.
  if (doc.querySelector('form,input,select,button,textarea,option,portal,fencedframe,applet')) {
    unsupported('interactive controls');
  }
  const rules = Array.from(doc.styleSheets).flatMap(sheet => Array.from(sheet.cssRules));
  // The frame may block an import. Its presence still places the input outside the offline subset.
  if (rules.some(rule => rule.type === 3) || doc.querySelector('link[rel~="stylesheet" i]')) {
    unsupported('external stylesheets');
  }
  const fonts = rules.filter((rule): rule is CSSFontFaceRule => rule.type === 5);
  if (fonts.length !== doc.fonts.size) unsupported('unresolved fonts');
  return fonts.map(embeddedFont).join('\n');
}

function embeddedFont(rule: CSSFontFaceRule): string {
  const src = rule.style.getPropertyValue('src').trim();
  const end = src.indexOf(')') + 1;
  const font = /^url\(["']?data:font\/(?:woff2?|ttf|otf);base64,[a-z0-9+/]+={0,2}["']?\)$/iu;
  const format = /^\s+format\(["']?[a-z0-9-]+["']?\)$/iu;
  if (!font.test(src.slice(0, end)) || (end < src.length && !format.test(src.slice(end)))) unsupported('unresolved fonts');
  return rule.cssText;
}

function assertStyles(element: Element, view: Window, style: CSSStyleDeclaration): void {
  for (const [name, supported] of Object.entries(effects)) {
    const value = style.getPropertyValue(name);
    // Computed image values expose CSS-escaped URLs as image values, including blocked loads.
    if (value && value !== supported) unsupported(name);
  }
  // Hidden content can have a used box even when no text or pixels belong in the download.
  if (style.display === 'none' || style.opacity === '0') unsupported('hidden layout boxes');
  if (['fixed', 'sticky'].includes(style.position) || style.display.includes('list-item')) {
    unsupported('fixed, sticky or list-item layout');
  }
  for (const pseudo of ['::before', '::after']) {
    if (!['none', 'normal'].includes(view.getComputedStyle(element, pseudo).content)) unsupported('generated content');
  }
}

function copyStyles(style: CSSStyleDeclaration, target: CSSStyleDeclaration): void {
  for (const name of properties) {
    const value = style.getPropertyValue(name);
    // One authored value can otherwise expand into thousands of inherited declarations.
    if (value.length > 512) unsupported('an oversized computed style');
    target.setProperty(name, value);
  }
  // Computed static insets have no effect, and the snapshot should not introduce positioning.
  if (style.position !== 'static') {
    for (const name of positionProperties) target.setProperty(name, style.getPropertyValue(name));
  }
}

interface SnapshotTree {
  readonly doc: XMLDocument;
  readonly view: Window;
  readonly viewport: {width: number; height: number};
  nodes: number;
}

function copyText(node: Node, parent: HTMLElement, tree: SnapshotTree): void {
  const text = node.nodeValue ?? '';
  // HTML can contain literal characters that cannot be represented by XML 1.0.
  if (/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(text)) {
    unsupported('text outside the XML character set');
  }
  const range = node.ownerDocument!.createRange();
  range.selectNodeContents(node);
  assertSnapshotBounds(range.getClientRects(), tree.viewport);
  parent.append(tree.doc.createTextNode(text));
}

function copyChildren(source: Element, target: HTMLElement, tree: SnapshotTree, depth: number): void {
  for (const child of source.childNodes) {
    if (++tree.nodes > maxNodes) unsupported('a screen above the node limit');
    // Comments and other non-rendered nodes are never serialized.
    if (child.nodeType === Node.TEXT_NODE) copyText(child, target, tree);
    if (child.nodeType === Node.ELEMENT_NODE) {
      const copy = copyElement(child as Element, tree, depth + 1);
      if (copy) target.append(copy);
    }
  }
}

function copyElement(source: Element, tree: SnapshotTree, depth: number): HTMLElement | undefined {
  const { namespaceURI, localName: tag } = source;
  if (namespaceURI === XHTML && metadata.has(tag)) return;
  const style = tree.view.getComputedStyle(source);
  // display:none removes the entire subtree from layout and paint.
  if (style.display === 'none') return;
  if (namespaceURI !== XHTML || !structuralTags.has(tag)) unsupported('visible markup outside the static subset');
  if (depth > maxDepth) unsupported('a screen above the nesting limit');
  assertStyles(source, tree.view, style);
  assertSnapshotElement(source, style, tree.viewport);
  // Links retain their computed visual styles on an inert span.
  const target = tree.doc.createElementNS(XHTML, tag === 'a' ? 'span' : tag);
  copyStyles(style, target.style);
  if (tag === 'img') target.setAttribute('src', snapshotImageSource(source as HTMLImageElement));
  copyChildren(source, target, tree, depth);
  return target;
}

function viewportTree(source: Document, tree: SnapshotTree): HTMLElement {
  const html = tree.doc.createElementNS(XHTML, 'div');
  const body = tree.doc.createElementNS(XHTML, 'div');
  const rootStyle = tree.view.getComputedStyle(source.documentElement);
  const bodyStyle = tree.view.getComputedStyle(source.body);
  assertStyles(source.documentElement, tree.view, rootStyle);
  assertStyles(source.body, tree.view, bodyStyle);
  assertSnapshotElement(source.documentElement, rootStyle, tree.viewport);
  assertSnapshotElement(source.body, bodyStyle, tree.viewport);
  copyStyles(rootStyle, html.style);
  copyStyles(bodyStyle, body.style);
  // HTML propagates a page background to the viewport. A nested XHTML div has no such rule.
  let background = rootStyle.backgroundColor;
  if (rootStyle.backgroundColor === 'rgba(0, 0, 0, 0)') {
    background = bodyStyle.backgroundColor;
    body.style.backgroundColor = 'transparent';
  }
  html.style.backgroundColor = 'transparent';
  const { width, height } = tree.viewport;
  const viewport = tree.doc.createElementNS(XHTML, 'div');
  viewport.style.cssText = `width:${width}px;height:${height}px;display:flow-root;background-color:${background}`;
  copyChildren(source.body, body, tree, 0);
  html.append(body);
  viewport.append(html);
  return viewport;
}

function snapshot(source: Document): { bytes: Uint8Array; mime: 'image/svg+xml' } {
  const fonts = assertDocument(source);
  const view = source.defaultView!;
  const viewport = snapshotGeometry(source);
  const doc = source.implementation.createDocument(SVG, 'svg');
  const root = doc.documentElement;
  const foreign = doc.createElementNS(SVG, 'foreignObject');
  for (const element of [root, foreign]) {
    element.setAttribute('width', String(viewport.width));
    element.setAttribute('height', String(viewport.height));
  }
  root.setAttribute('viewBox', `0 0 ${viewport.width} ${viewport.height}`);
  const content = viewportTree(source, { doc, viewport, view, nodes: 0 });
  if (fonts) {
    const style = doc.createElementNS(XHTML, 'style');
    style.textContent = fonts;
    content.prepend(style);
  }
  foreign.append(content);
  root.append(foreign);
  const bytes = new TextEncoder().encode(new XMLSerializer().serializeToString(doc));
  if (bytes.length > maxBytes) rejectInput('canvas.export.bytes', 'SVG must contain 1–8388608 bytes.');
  return { bytes, mime: 'image/svg+xml' };
}

/** Bind the optional screen snapshot SVG method to a host-authorized offline document resolver. */
export function createBrowserSvg(
  environment: BrowserMeasureEnvironment,
  options: { readonly timeoutMs?: number } = {},
): NonNullable<CanvasRenderPort['renderSvg']> {
  const timeoutMs = offlineTimeout(options.timeoutMs);
  return (request, { signal }) => withOfflineDocument(environment, request, signal, timeoutMs, snapshot);
}
