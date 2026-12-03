import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { cssUrlTokens } from './css-urls.js';
import { dynamicAssetBudget, scriptAssetLocations, takeDynamicUrl, type DynamicAssetBudget } from './dynamic-asset-locations.js';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];
export interface HtmlUrlLocation { start: number; end: number; kind: 'url' | 'srcset' | 'css' | 'action'; attribute?: string; identity?: boolean }
const URL_ATTRIBUTES: ReadonlySet<string> = new Set(['src', 'href', 'poster']);

/** The exact attribute value range, preserving quotes, spacing and all surrounding source bytes. */
function attributeLocation({ html, start, end, kind }: { html: string; start: number; end: number; kind: HtmlUrlLocation['kind'] }, _optional = {}): HtmlUrlLocation | undefined {
  const raw = html.slice(start, end);
  const prefix = /^[^\s=]+\s*=\s*/.exec(raw);
  if (!prefix) return undefined;
  const valueStart = start + prefix[0].length;
  const quoted = html[valueStart] === '"' || html[valueStart] === "'";
  return { start: valueStart + Number(quoted), end: end - Number(quoted), kind };
}

/** Only social-image metadata content carries a URL. */
function isImageMetadata({ element }: { element: Element }, _optional = {}): boolean {
  const property = element.attrs.find(attr => attr.name === 'property' || attr.name === 'name')?.value.toLowerCase();
  return property === 'og:image' || property === 'twitter:image';
}

/** Attribute kinds are shared by rewriting, crawling and diagnostic references. Script-read
 *  `data-*-href`/`-src` values (the see-more button's batch URL) are URLs too; references skip them. */
function attributeKind({ element, name }: { element: Element; name: string }, _optional = {}): HtmlUrlLocation['kind'] | undefined {
  const urlName = normalizedUrlAttribute(name);
  if (URL_ATTRIBUTES.has(urlName)) return 'url';
  if (urlName === 'srcset') return 'srcset';
  if (name === 'style') return 'css';
  if (name === 'action' && element.tagName === 'form') return 'action';
  if (name === 'content' && element.tagName === 'meta' && isImageMetadata({ element })) return 'url';
  return undefined;
}

function normalizedUrlAttribute(name: string): string {
  return /^data-(?:[\w-]*-)?(href|src|srcset|poster)$/.exec(name)?.[1] ?? name;
}

/** Style text is CSS; every other element's text remains untouched. */
function styleLocations({ element }: { element: Element }, _optional = {}): HtmlUrlLocation[] {
  if (element.tagName !== 'style') return [];
  // parse5 emits style's raw text children with locations when sourceCodeLocationInfo is on.
  return element.childNodes.map<HtmlUrlLocation>(child => ({
    start: child.sourceCodeLocation!.startOffset, end: child.sourceCodeLocation!.endOffset, kind: 'css',
  }));
}

/** Canonical identity and feed discovery must remain absolute when a download relocates files. */
function isIdentityLink({ element }: { element: Element }, _optional = {}): boolean {
  if (element.tagName !== 'link') return false;
  const rel = element.attrs.find(attr => attr.name === 'rel')?.value.toLowerCase().split(/\s+/) ?? [];
  const type = element.attrs.find(attr => attr.name === 'type')?.value.toLowerCase();
  return rel.includes('canonical') || (rel.includes('alternate') && (type === 'application/rss+xml' || type === 'application/atom+xml'));
}

/** Only inline JavaScript and JSON scripts supply literal assets, never external-script fallback text. */
function isInlineAssetScript(element: Element): boolean {
  if (element.tagName !== 'script' || element.attrs.some(attr => attr.name === 'src')) return false;
  const type = element.attrs.find(attr => attr.name === 'type')?.value.trim().toLowerCase() ?? '';
  return /^(?:|module|(?:text|application)\/(?:javascript|ecmascript)|application\/(?:ld\+)?json)$/.test(type);
}

function inlineLocations({ element, html, budget }: { element: Element; html: string; budget: DynamicAssetBudget }, _optional = {}): HtmlUrlLocation[] {
  if (!isInlineAssetScript(element)) return [];
  const source = element.sourceCodeLocation;
  if (!source?.startTag) return [];
  const start = source.startTag.endOffset;
  return scriptAssetLocations({ script: html.slice(start, source.endTag?.startOffset ?? source.endOffset), start, budget });
}

/** Collect real URL/style positions and bounded whole-URL data attributes. Inline literals
 * are discovery-only so relocating output never changes authored JavaScript semantics. */
function elementLocations({ element, html, budget }: { element: Element; html: string; budget: DynamicAssetBudget }, _optional = {}): HtmlUrlLocation[] {
  const locations: HtmlUrlLocation[] = [];
  for (const attr of element.attrs) {
    const kind = assetAttributeKind({ element, attr, budget });
    const source = element.sourceCodeLocation?.attrs?.[attr.name];
    if (!kind || !source) continue;
    const location = attributeLocation({ html, start: source.startOffset, end: source.endOffset, kind });
    if (location) locations.push({ ...location, attribute: attr.name, ...(isIdentityLink({ element }) ? { identity: true } : {}) });
  }
  locations.push(...styleLocations({ element }));
  return locations;
}

function assetAttributeKind({ element, attr, budget }: { element: Element; attr: { name: string; value: string }; budget: DynamicAssetBudget }, _optional = {}): HtmlUrlLocation['kind'] | undefined {
  const kind = attributeKind({ element, name: attr.name });
  if (kind) return kind;
  if (!attr.name.startsWith('data-')) return undefined;
  return takeDynamicUrl({ value: attr.value, budget }) ? 'url' : undefined;
}

function enqueueChildNodes({ node, pending }: { node: Node; pending: Node[] }): void {
  if (!('childNodes' in node)) return;
  for (const child of [...node.childNodes].reverse()) pending.push(child);
}

function appendInlineScriptLocations({ scripts, html, budget, locations }: {
  scripts: readonly Element[];
  html: string;
  budget: DynamicAssetBudget;
  locations: HtmlUrlLocation[];
}): void {
  for (const element of scripts) locations.push(...inlineLocations({ element, html, budget }));
}

/** Source ranges from the workspace's HTML parser; no serialization can alter article content.
 * @complexity O(n + a log a) in HTML bytes and source attributes; iterative traversal avoids recursion limits. */
export function htmlUrlLocations({ html }: { html: string }, optional: { scriptAssets?: boolean } = {}): HtmlUrlLocation[] {
  const pending: Node[] = [parse(html, { sourceCodeLocationInfo: true })];
  const locations: HtmlUrlLocation[] = [];
  const budget = dynamicAssetBudget({});
  const scripts: Element[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    enqueueChildNodes({ node, pending });
    if ('tagName' in node) {
      locations.push(...elementLocations({ element: node, html, budget }));
      if (node.tagName === 'script') scripts.push(node);
    }
    if ('content' in node) pending.push(node.content);
  }
  // Attributes have priority so crawl admission matches base-path rewriting, which never scans JS.
  if (optional.scriptAssets) appendInlineScriptLocations({ scripts, html, budget, locations });
  return locations.sort((a, b) => a.start - b.start);
}


/** Generated llms indexes use one Markdown list link per line; prose stays untouched.
 * @complexity O(body bytes), returning destination ranges only; no effects.
 */
function markdownLinkLocations({ body }: { body: string }, _optional = {}): HtmlUrlLocation[] {
  return [...body.matchAll(/^- \[[^\r\n]*\]\(([^)\r\n]*)\)/gm)].map(match => ({
    start: match.index! + match[0].length - match[1]!.length - 1,
    end: match.index! + match[0].length - 1, kind: 'url',
  }));
}

/** CSS, Markdown indexes, sitemap and manifest positions use their response format, never an HTML text scan. */
export function exportUrlLocations({ body, contentType }: { body: string; contentType: string }, _optional = {}): HtmlUrlLocation[] {
  if (/^text\/html\b/i.test(contentType)) return htmlUrlLocations({ html: body });
  if (/^text\/css\b/i.test(contentType)) return cssUrlTokens({ css: body }).map(({ start, end }) => ({ start, end, kind: 'css' }));
  if (/^text\/markdown\b/i.test(contentType)) return markdownLinkLocations({ body });
  if (/\bxml\b/i.test(contentType)) return [...body.matchAll(/<((?:[\w-]+:)?loc)>([^<]*)<\/\1>/g)].map(match => ({ start: match.index! + match[1]!.length + 2, end: match.index! + match[0].length - match[1]!.length - 3, kind: 'url' }));
  if (!/\bjson\b/i.test(contentType)) return [];
  try { JSON.parse(body); } catch { return []; }
  return [...body.matchAll(/"(?:href|src|url)"\s*:\s*("(?:[^"\\]|\\.)*")/g)].map(match => ({ start: match.index! + match[0].length - match[1]!.length + 1, end: match.index! + match[0].length - 1, kind: 'url' }));
}
