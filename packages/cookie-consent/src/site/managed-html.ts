import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { escapeHtml } from '@jini-ai/core/text';
import { OPTIONAL, type Category } from '../contract.js';
import { consentSourceHost } from './trackers.js';
import { resolveTrackerHost, type TrackerFinding, type TrackerHostPolicy } from './host-policy.js';

type Element = DefaultTreeAdapterMap['element'];
type Edit = { start: number; end: number; replacement: string };

export interface PreparedConsentHtml {
  html: string;
  trackers: TrackerFinding[];
  hasHeldItems: boolean;
}

const SCRIPT_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript', 'application/ecmascript', 'text/ecmascript',
  'application/x-javascript', 'application/x-ecmascript', 'text/javascript1.0', 'text/javascript1.1',
  'text/javascript1.2', 'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5',
  'text/jscript', 'text/livescript', 'text/x-javascript', 'text/x-ecmascript']);

// Some vendor snippets put initialization in a second script without a URL, or build the URL in pieces.
const INLINE_TAGS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bgtag\s*\(\s*['"](?:config|event)['"]|['"]\.google-analytics\.com\/ga\.js/i, 'google-analytics.com'],
  [/\bfbq\s*\(\s*['"](?:init|track|trackCustom)['"]/, 'connect.facebook.net'],
  [/\bttq\.(?:load|page|track)\s*\(/, 'analytics.tiktok.com'],
  [/\b_linkedin_partner_id\s*=/, 'snap.licdn.com'],
  [/['"]\.hotjar\.com\/c\/hotjar-/, 'static.hotjar.com'],
  [/\bclarity\s*\(\s*['"](?:set|identify|event)['"]/, 'www.clarity.ms'],
];

/** Inline tag signatures only classify an element. The source is never evaluated or edited. */
function inlineHosts(text: string): string[] {
  const urls = text.match(/(?:https?:)?\/\/[^\s'"<>`]+/gi) ?? [];
  return [...urls.flatMap(src => consentSourceHost({ src }) ?? []),
    ...INLINE_TAGS.flatMap(([signature, host]) => signature.test(text) ? [host] : [])];
}

function scriptHosts({ node, attrs, source }: { node: Element; attrs: Map<string, string>; source: string }): string[] {
  const type = (attrs.get('type') ?? '').trim().toLowerCase();
  if (node.tagName !== 'script' || !SCRIPT_TYPES.has(type)) return [];
  const src = attrs.get('src') ?? attrs.get('href');
  if (src !== undefined) return [consentSourceHost({ src })].filter((host): host is string => host !== undefined);
  const location = node.sourceCodeLocation;
  return location?.startTag ? inlineHosts(source.slice(location.startTag.endOffset, location.endTag?.startOffset ?? location.endOffset)) : [];
}

/** Keep the original start tag, attributes, script text and end tag together in inert HTML. */
export function heldScriptMarkup({ script, categories }: { script: string; categories: readonly Category[] }, _optional = {}): string {
  return `<template data-jini-held-script="${categories.join(' ')}">${script}</template>`;
}

function scriptEdit({ node, trackers, html }: { node: Element; trackers: readonly TrackerFinding[]; html: string }): Edit | undefined {
  const location = node.sourceCodeLocation;
  if (!location) return undefined;
  const { startOffset: start, endOffset: end } = location;
  if (trackers.some(tracker => tracker.decision === 'remove')) return { start, end, replacement: '' };
  const categories = [...new Set(trackers.filter(tracker => tracker.decision === 'ask').map(tracker => tracker.category))];
  if (!categories.length) return undefined;
  const template = heldScriptMarkup({ script: html.slice(start, end), categories });
  // The SVG description is an HTML integration point, so its template is inert even inside SVG.
  return { start, end, replacement: node.namespaceURI === 'http://www.w3.org/2000/svg' ? `<desc>${template}</desc>` : template };
}

function videoEdit({ node, attrs }: { node: Element; attrs: Map<string, string> }): Edit | undefined {
  if (node.tagName !== 'iframe') return undefined;
  const src = attrs.get('src');
  const start = node.sourceCodeLocation?.startTag;
  if (!src || !start || !isVideoEmbed(src)) return undefined;
  const retained = node.attrs.filter(attr => !['src', 'srcdoc', 'data-src', 'data-jini-consent', 'data-consent-category'].includes(attr.name));
  const attributes = retained.map(({ name, value }) => ` ${name}="${escapeHtml({ text: value })}"`).join('');
  return { start: start.startOffset, end: start.endOffset,
    replacement: `<iframe${attributes} data-src="${escapeHtml({ text: src })}" data-jini-consent='["functional"]'>` };
}

function isVideoEmbed(src: string): boolean {
  const host = consentSourceHost({ src });
  return host !== undefined && ['youtube.com', 'www.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'player.vimeo.com'].includes(host);
}

function alreadyHeld({ node, attrs }: { node: Element; attrs: Map<string, string> }): boolean {
  if (node.tagName === 'form') return true;
  if (node.tagName === 'iframe') return attrs.has('data-src') && attrs.has('data-jini-consent');
  if (node.tagName === 'template') return attrs.has('data-jini-held-script') || attrs.has('data-jini-consent-resource');
  return node.tagName === 'script' && attrs.get('type') === 'text/plain' && OPTIONAL.some(category => category === attrs.get('data-consent-category'));
}

function attributes(node: Element): Map<string, string> {
  return new Map(node.attrs.map(({ name, value }) => [name, value]));
}

function scriptFindings({ node, attrs, html, trackerPolicy }: {
  node: Element; attrs: Map<string, string>; html: string; trackerPolicy?: TrackerHostPolicy | undefined;
}): TrackerFinding[] {
  return scriptHosts({ node, attrs, source: html }).flatMap(host => resolveTrackerHost({ host, trackerPolicy }) ?? []);
}

/** Read renderer-owned templates without traversing arbitrary authored templates. */
function heldFindings({ node, html, trackerPolicy }: {
  node: Element; html: string; trackerPolicy?: TrackerHostPolicy | undefined;
}): TrackerFinding[] {
  if (!('content' in node)) return [];
  const template = node as DefaultTreeAdapterMap['template'];
  return template.content.childNodes.flatMap(child => 'tagName' in child ? scriptFindings({ node: child, attrs: attributes(child), html, trackerPolicy }) : []);
}

/** Parsed locations mark the only edits. Sorting also handles nodes relocated by the HTML parser. */
function applyEdits({ html, edits }: { html: string; edits: Edit[] }): string {
  let cursor = 0;
  const output: string[] = [];
  for (const { start, end, replacement } of edits.sort((a, b) => a.start - b.start)) {
    output.push(html.slice(cursor, start), replacement);
    cursor = end;
  }
  return output.join('') + html.slice(cursor);
}

function* authoredElements(html: string): Generator<Element> {
  const pending = [...parse(html, { sourceCodeLocationInfo: true }).childNodes].reverse();
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (!('tagName' in node)) continue;
    yield node;
    // Template descendants are already inert and belong to the code that may later instantiate them.
    for (const child of [...node.childNodes].reverse()) pending.push(child);
  }
}

/** Prepare authored markup before serving it. Only known tracker elements and managed video tags
 * change delivery. @complexity O(HTML bytes + edits × log edits). */
export function prepareConsentHtml({ html, trackerPolicy }: {
  html: string; trackerPolicy?: TrackerHostPolicy | undefined;
}, _optional = {}): PreparedConsentHtml {
  const edits: Edit[] = [];
  const trackers = new Map<string, TrackerFinding>();
  let hasHeldItems = false;
  for (const node of authoredElements(html)) {
    const attrs = attributes(node);
    const matches = attrs.has('data-jini-held-script') ? heldFindings({ node, html, trackerPolicy }) : scriptFindings({ node, attrs, html, trackerPolicy });
    matches.forEach(tracker => trackers.set(tracker.host, tracker));
    const edit = scriptTransform({ node, attrs, matches, html });
    if (edit) edits.push(edit);
    hasHeldItems ||= edit?.held === true || alreadyHeld({ node, attrs });
  }
  return { html: applyEdits({ html, edits }), trackers: [...trackers.values()], hasHeldItems };
}

function scriptTransform({ node, attrs, matches, html }: {
  node: Element; attrs: Map<string, string>; matches: TrackerFinding[]; html: string;
}): (Edit & { held: boolean }) | undefined {
  const edit = node.tagName === 'script' ? scriptEdit({ node, trackers: matches, html }) : videoEdit({ node, attrs });
  return edit && { ...edit, held: edit.replacement !== '' };
}
