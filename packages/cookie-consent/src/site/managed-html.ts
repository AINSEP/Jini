import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { escapeHtml } from '@jini-ai/core/text';
import { OPTIONAL, type Category, type DeclaredScript } from '../contract.js';
import { DENIED } from '../contracts/policy.js';
import { allows, validateScripts } from '../contracts/scripts.js';
import { consentSourceHost } from './trackers.js';
import { resolveTrackerHost, resolveTrackerSource, type TrackerFinding, type TrackerHostPolicy } from './host-policy.js';

type Element = DefaultTreeAdapterMap['element'];
type Edit = { start: number; end: number; replacement: string };

export interface PreparedConsentHtml {
  html: string;
  trackers: TrackerFinding[];
  hasHeldItems: boolean;
}

const LEGACY_CATEGORY = 'data-consent-category';
const SCRIPT_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript', 'application/ecmascript', 'text/ecmascript',
  'application/x-javascript', 'application/x-ecmascript', 'text/javascript1.0', 'text/javascript1.1',
  'text/javascript1.2', 'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5',
  'text/jscript', 'text/livescript', 'text/x-javascript', 'text/x-ecmascript']);

// Some vendor snippets put initialization in a second script without a URL, or build the URL in pieces.
const INLINE_TAGS: ReadonlyArray<readonly [RegExp, string]> = [
  [/['"]edge\.fullstory\.com\/s\/fs\.js/i, 'edge.fullstory.com'],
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
  if (node.tagName !== 'script') return [];
  const type = (attrs.get('type') ?? '').trim().toLowerCase();
  const legacy = type === 'text/plain' && attrs.has(LEGACY_CATEGORY);
  if (!legacy && !SCRIPT_TYPES.has(type)) return [];
  const src = legacy ? attrs.get('data-src') : attrs.get('src') ?? attrs.get('href');
  if (src !== undefined) return [consentSourceHost({ src })].filter((host): host is string => host !== undefined);
  return inlineScriptHosts(node, source);
}

function inlineScriptHosts(node: Element, source: string): string[] {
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
  const ask = trackers.filter(tracker => tracker.decision === 'ask');
  if (!ask.length) return undefined;
  const legacyCategory = node.attrs.find(attr => attr.name === LEGACY_CATEGORY)?.value;
  const categories = [...new Set([...ask.map(tracker => tracker.category), ...OPTIONAL.filter(category => category === legacyCategory)])];
  const template = heldScriptMarkup({ script: html.slice(start, end), categories });
  // The SVG description is an HTML integration point, so its template is inert even inside SVG.
  return { start, end, replacement: node.namespaceURI === 'http://www.w3.org/2000/svg' ? `<desc>${template}</desc>` : template };
}

function videoEdit({ node, attrs }: { node: Element; attrs: Map<string, string> }): Edit | undefined {
  if (node.tagName !== 'iframe') return undefined;
  // Lazy video markup needs the same managed activation path as an eager iframe.
  const src = attrs.get('src') || (!attrs.has('data-jini-consent') && attrs.get('data-src'));
  const start = node.sourceCodeLocation?.startTag;
  if (!src || !start || !isVideoEmbed(src)) return undefined;
  const retained = node.attrs.filter(attr => !['src', 'srcdoc', 'data-src', 'data-jini-consent', LEGACY_CATEGORY].includes(attr.name));
  const attributes = retained.map(({ name, value }) => ` ${name}="${escapeHtml({ text: value })}"`).join('');
  const legacy = attrs.get(LEGACY_CATEGORY);
  const categories = ['functional', ...OPTIONAL.filter(category => category !== 'functional' && category === legacy)];
  return { start: start.startOffset, end: start.endOffset,
    replacement: `<iframe${attributes} data-src="${escapeHtml({ text: src })}" data-jini-consent='${JSON.stringify(categories)}'>` };
}

function isVideoEmbed(src: string): boolean {
  const host = consentSourceHost({ src });
  return host !== undefined && ['youtube.com', 'www.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'player.vimeo.com'].includes(host);
}

function alreadyHeld({ node, attrs }: { node: Element; attrs: Map<string, string> }): boolean {
  if (node.tagName === 'form') return true;
  if (node.tagName === 'iframe') return attrs.has('data-src') && attrs.has('data-jini-consent');
  if (node.tagName === 'template') return attrs.has('data-jini-held-script') || attrs.has('data-jini-consent-resource');
  return node.tagName === 'script' && attrs.get('type') === 'text/plain' && OPTIONAL.some(category => category === attrs.get(LEGACY_CATEGORY));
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
function heldScript(node: Element): Element | undefined {
  if (node.tagName !== 'template' || !('content' in node)) return undefined;
  const children = (node as DefaultTreeAdapterMap['template']).content.childNodes;
  const child = children[0];
  if (children.length !== 1 || !child || !('tagName' in child)) return undefined;
  return child.tagName === 'script' ? child : undefined;
}

/** A cached template may predate the owner's choice. Reuse source offsets to preserve every byte. */
function refreshHold({ node, original, matches, html }: {
  node: Element; original: Element; matches: TrackerFinding[]; html: string;
}): (Edit & { held: boolean }) | undefined {
  const wrapper = node.sourceCodeLocation;
  const source = original.sourceCodeLocation;
  if (!wrapper || !source || !matches.length) return undefined;
  const range = { start: wrapper.startOffset, end: wrapper.endOffset };
  if (matches.some(match => match.decision === 'remove')) return { ...range, replacement: '', held: false };
  const attrs = attributes(original);
  // Generated declarations also carry manifest purposes. Only the declaration renderer can relax those.
  if (attrs.has('data-jini-declared-script')) return undefined;
  const edit = scriptEdit({ node: original, trackers: matches, html });
  return { ...range, replacement: edit?.replacement ?? html.slice(source.startOffset, source.endOffset),
    held: Boolean(edit) || alreadyHeld({ node: original, attrs }) };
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

function prepareElement({ node, html, trackerPolicy }: {
  node: Element; html: string; trackerPolicy: TrackerHostPolicy | undefined;
}) {
  const attrs = attributes(node);
  const original = attrs.has('data-jini-held-script') ? heldScript(node) : undefined;
  const matches = scriptFindings({ node: original ?? node, attrs: original ? attributes(original) : attrs, html, trackerPolicy });
  const edit = original ? refreshHold({ node, original, matches, html }) : scriptTransform({ node, attrs, matches, html });
  return { matches, edit, held: edit?.held ?? alreadyHeld({ node, attrs }) };
}

/** Prepare authored markup before serving it. Only known tracker elements and managed video tags
 * change delivery. @complexity O(HTML bytes + edits × log edits). */
export function prepareConsentHtml({ html, trackerPolicy, scripts }: {
  html: string; trackerPolicy?: TrackerHostPolicy | undefined; scripts?: readonly DeclaredScript[];
}, { onHeldAuthoredTracker }: { onHeldAuthoredTracker?: (finding: TrackerFinding) => void } = {}): PreparedConsentHtml {
  const edits: Edit[] = [];
  const trackers = new Map<string, TrackerFinding>();
  let hasHeldItems = false;
  for (const node of authoredElements(html)) {
    const { matches, edit, held } = prepareElement({ node, html, trackerPolicy });
    matches.forEach(tracker => trackers.set(tracker.host, tracker));
    // Inventory includes removed elements for review. Only surviving holds can pause tracking.
    if (onHeldAuthoredTracker && edit?.replacement !== '') matches.filter(match => match.decision === 'ask').forEach(onHeldAuthoredTracker);
    if (edit) edits.push(edit);
    hasHeldItems ||= held;
  }
  const heldDeclarations = addDeclaredEvidence({ scripts, trackerPolicy, trackers });
  return { html: applyEdits({ html, edits }), trackers: [...trackers.values()], hasHeldItems: hasHeldItems || heldDeclarations };
}

/** Manifest and plugin scripts participate even when their tags have yet to be constructed. */
function addDeclaredEvidence({ scripts, trackerPolicy, trackers }: {
  scripts: readonly DeclaredScript[] | undefined; trackerPolicy: TrackerHostPolicy | undefined; trackers: Map<string, TrackerFinding>;
}): boolean {
  let held = false;
  for (const script of validateScripts({ scripts }).scripts) {
    const finding = resolveTrackerSource({ src: script.src, trackerPolicy });
    if (finding) trackers.set(finding.host, finding);
    if (finding?.decision === 'remove') continue;
    held ||= finding?.decision === 'ask' || !allows({ state: { allowed: DENIED }, consent: script.consent });
  }
  return held;
}

function scriptTransform({ node, attrs, matches, html }: {
  node: Element; attrs: Map<string, string>; matches: TrackerFinding[]; html: string;
}): (Edit & { held: boolean }) | undefined {
  const edit = node.tagName === 'script' ? scriptEdit({ node, trackers: matches, html }) : videoEdit({ node, attrs });
  return edit && { ...edit, held: edit.replacement !== '' };
}
