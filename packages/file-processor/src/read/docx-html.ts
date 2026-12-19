import { imageSize } from 'image-size';
import { defaultTreeAdapter, html, parseFragment, serialize, type DefaultTreeAdapterTypes as Ast } from 'parse5';
import { requireWithin } from '../base/limits.js';

const tags: readonly string[] = ['p', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 's',
  'strike', 'del', 'u', 'code', 'pre', 'blockquote', 'sub', 'sup', 'mark', 'ul', 'ol', 'li', 'br', 'hr', 'a', 'img',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'];
const blockTags: readonly string[] = ['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'li', 'hr', 'img', 'tr'];
const rasterTypes: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const styles: Readonly<Record<string, RegExp>> = {
  'font-family': /^[\p{L}\d ,'"-]{1,100}$/u,
  'font-size': /^\d{1,3}(?:\.\d{1,2})?(?:px|pt)$/u,
  'font-weight': /^(?:normal|bold|[1-9]00)$/u,
  'font-style': /^(?:normal|italic)$/u,
  'text-align': /^(?:left|right|center|justify)$/u,
  'text-decoration': /^(?:underline|line-through)$/u,
  color: /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/u,
  'background-color': /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/u,
  'line-height': /^(?:1|1\.15|1\.5|2)$/u,
  'margin-inline-start': /^(?:24|48|72|96|120|144|168|192)px$/u,
};

export function matchesDocxRaster({ bytes, mime }: { bytes: Uint8Array; mime: string }): boolean {
  try {
    const { type } = imageSize(bytes);
    return typeof type === 'string' && Object.hasOwn(rasterTypes, type) && rasterTypes[type] === mime;
  } catch {
    // Incorrectly declared or truncated images must never become renderable data URLs.
    return false;
  }
}

function safeStyle(value: string): string {
  const declarations: string[] = [];
  for (const declaration of value.split(';')) {
    const [property = '', content = '', extra] = declaration.split(':');
    const key = property.trim().toLowerCase();
    const token = content.trim();
    // CSS escapes, URLs, functions and declarations outside the supported formatting subset are dropped.
    if (extra === undefined && Object.hasOwn(styles, key) && styles[key]!.test(token)) declarations.push(`${key}: ${token}`);
  }
  return declarations.join('; ');
}

type RasterValidation = 'signature' | 'declared-type';

function safeRasterSource(value: string, validation: RasterValidation): boolean {
  const raster = /^data:(image\/(?:png|jpeg|gif|webp));base64,([a-zA-Z0-9+/]+={0,2})$/u.exec(value);
  return !!raster && (validation === 'declared-type' || matchesDocxRaster({ bytes: Buffer.from(raster[2]!, 'base64'), mime: raster[1]! }));
}

function safeLink(value: string): boolean {
  // Avoid protocol-relative URLs and control characters that browsers may remove before URL parsing.
  return !/[\u0000-\u0020\u007f]/u.test(value) && /^(?:https?:\/\/|mailto:|#)/iu.test(value);
}

function safeImageAttribute(name: string, value: string, validation: RasterValidation): boolean {
  if (name === 'src') return safeRasterSource(value, validation);
  return name === 'alt' || (/^(?:width|height)$/u.test(name) && /^[1-9]\d{0,3}$/u.test(value));
}

function safeAnchorAttribute({ name, value, externalLinks }: { name: string; value: string; externalLinks: boolean }): boolean {
  // DOCX output must remain offline, including future versions of the HTML converter.
  if (name === 'href') return safeLink(value) && (externalLinks || value.startsWith('#'));
  return name === 'id' && /^[\w-]+$/u.test(value);
}

function safeAttribute({ tag, name, value, externalLinks, rasterValidation }: { tag: string; name: string; value: string; externalLinks: boolean; rasterValidation: RasterValidation }): boolean {
  if (tag === 'img') return safeImageAttribute(name, value, rasterValidation);
  if (tag === 'a') return safeAnchorAttribute({ name, value, externalLinks });
  if (tag === 'td' || tag === 'th') return /^(?:colspan|rowspan)$/u.test(name) && /^[1-9]\d?$/u.test(value);
  return tag === 'ol' && name === 'start' && /^[1-9]\d{0,4}$/u.test(value);
}

function cleanAttributes(element: Ast.Element, { generatedStyles, externalLinks, rasterValidation }: Context): void {
  const attrs: Ast.Element['attrs'] = [];
  for (const { name, value } of element.attrs) {
    // The generated class names are private to Mammoth conversion and never survive into the HTML.
    const inline = name === 'style' ? value : generatedStyles.get(value);
    if (name === 'style' || (name === 'class' && inline !== undefined)) {
      const cleaned = safeStyle(inline ?? '');
      if (cleaned) attrs.push({ name: 'style', value: cleaned });
    } else if (safeAttribute({ tag: element.tagName, name, value, externalLinks, rasterValidation })) {
      attrs.push({ name, value });
    }
  }
  element.attrs = attrs;
}

export interface DocxHtmlStructureLimits {
  readonly maxNodes?: number;
  readonly maxSiblings?: number;
  readonly maxTableCells?: number;
}

type Context = { rasterValidation: RasterValidation; maxNodes: number; maxTableCells: number; nodes: number; blocks: number; cells: number; maxBlocks: number; externalLinks: boolean; generatedStyles: ReadonlyMap<string, string> };
function countElement(node: Ast.Element, state: Context): void {
  if (blockTags.includes(node.tagName)) {
    state.blocks++;
    requireWithin({ count: state.blocks, max: state.maxBlocks, message: 'The Word HTML contains too many blocks.' });
  }
  if (node.tagName === 'td' || node.tagName === 'th') {
    // Count empty cells and merged columns as work even when their source text is small.
    state.cells += Number(node.attrs.find(attr => attr.name === 'colspan')?.value ?? '1');
    requireWithin({ count: state.cells, max: state.maxTableCells, message: 'The Word HTML contains too many table cells.' });
  }
}

function keepNode({ node, depth, state }: { node: Ast.ChildNode; depth: number; state: Context }): boolean {
  state.nodes++;
  requireWithin({ count: state.nodes, max: state.maxNodes, message: 'The Word HTML contains too many nodes.' });
  requireWithin({ count: depth, max: 64, message: 'The Word HTML is nested too deeply.' });
  if (!defaultTreeAdapter.isElementNode(node)) return defaultTreeAdapter.isTextNode(node);
  // Drop whole foreign and active subtrees, including SVG, MathML and templates.
  if (node.namespaceURI !== html.NS.HTML || !tags.includes(node.tagName)) return false;
  cleanAttributes(node, state);
  // An image whose source was rejected cannot appear as a broken placeholder with attacker-controlled attributes.
  if (node.tagName === 'img' && !node.attrs.some(attr => attr.name === 'src')) return false;
  countElement(node, state);
  node.childNodes = node.childNodes.filter(child => keepNode({ node: child, depth: depth + 1, state }));
  return true;
}

function boundedTree(maxSiblings: number): typeof defaultTreeAdapter {
  function boundChildren(parent: Ast.ParentNode): void {
    // parse5 moves fragment children one by one. A broad tree makes that operation quadratic.
    requireWithin({ count: parent.childNodes.length + 1, max: maxSiblings, message: 'The Word HTML contains too many sibling nodes.' });
  }
  return {
    ...defaultTreeAdapter,
    appendChild(parent, child) {
      boundChildren(parent);
      defaultTreeAdapter.appendChild(parent, child);
    },
    insertBefore(parent, child, reference) {
      boundChildren(parent);
      defaultTreeAdapter.insertBefore(parent, child, reference);
    },
  };
}

export function cleanDocxHtml({
  source, maxBlocks = 50_000, externalLinks = false, generatedStyles = new Map<string, string>(),
  rasterValidation = 'signature', structure = {},
}: {
  source: string; maxBlocks?: number; externalLinks?: boolean; generatedStyles?: ReadonlyMap<string, string>;
  rasterValidation?: RasterValidation; structure?: DocxHtmlStructureLimits;
}): string {
  const { maxNodes = 50_000, maxSiblings = 4096, maxTableCells = 10_000 } = structure;
  const fragment = parseFragment(source, { treeAdapter: boundedTree(maxSiblings) });
  const state = { nodes: 0, blocks: 0, cells: 0, maxBlocks, externalLinks, generatedStyles, rasterValidation, maxNodes, maxTableCells };
  fragment.childNodes = fragment.childNodes.filter(node => keepNode({ node, depth: 1, state }));
  return serialize(fragment);
}
