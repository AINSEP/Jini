/** @file Holds pasted tracking tags in authored HTML until consent. Each matching element is wrapped, bytes
 * unchanged, in the inert `<template>` the consent client already activates. Nothing else in the page is
 * changed, reordered or serialized again. The host calls this while building a page; nothing calls it implicitly. */
import { tokenizer, tokTypes } from 'acorn';
import { parse, parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { OPTIONAL, type ConsentConfig } from '../contract.js';
import { siteConsentEnabled } from '../contracts/activation.js';
import { holdTrackerScripts, validateScripts } from '../contracts/scripts.js';
import type { DeclaredScript } from '../contract.js';
import { resolveTracker, type HostChoice, type TrackerOptions, type TrackerCategory, type TrackerHold } from '../contracts/trackers.js';

type Node = DefaultTreeAdapterMap['childNode'];
type Element = DefaultTreeAdapterMap['element'];

/** One tag now waiting for a visitor's choice. */
export interface HeldTracker { host: string; name: string; category: TrackerCategory; tag: string }

const RESOURCE: Readonly<Record<string, string>> = { script: 'src', iframe: 'src', img: 'src', embed: 'src', object: 'data', link: 'href' };
const SCRIPT_TYPES = ['', 'module', 'text/javascript', 'application/javascript'];
const FETCHING_RELS = ['preload', 'modulepreload', 'preconnect', 'dns-prefetch', 'prefetch', 'stylesheet'];
// A loader address has a host and a path, so a comment that only names a vendor does not match.
const LOADER_URL = /(?:https?:)?\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[^\s'"`<>\\)]*/gi;

const attribute = (node: Element, name: string) => node.attrs.find(attr => attr.name === name)?.value;

function runs(node: Element): boolean {
  if (node.tagName === 'script') return SCRIPT_TYPES.includes((attribute(node, 'type') ?? '').trim().toLowerCase());
  if (node.tagName !== 'link') return true;
  return (attribute(node, 'rel') ?? '').toLowerCase().split(/\s+/).some(rel => FETCHING_RELS.includes(rel));
}

// Tokenize only candidate scripts. Comments and regular expressions are not loader strings.
function loaderUrls(code: string): string[] {
  if (!code.includes('/')) return [];
  const urls: string[] = [];
  try {
    for (const token of tokenizer(code, { ecmaVersion: 'latest', sourceType: 'module' })) {
      if (token.type === tokTypes.string || token.type === tokTypes.template) {
        urls.push(...String('value' in token ? token.value : code.slice(token.start, token.end)).match(LOADER_URL) ?? []);
      }
    }
    return urls;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // Preserve the original conservative check for syntax the tokenizer cannot read.
    return code.replaceAll('\\/', '/').match(LOADER_URL) ?? [];
  }
}

const text = (node: Element) => node.childNodes.map(child => 'value' in child ? child.value : '').join('');

/** The addresses an element would request: its resource attribute, or the loader URLs an inline script names. */
function addresses(node: Element): readonly string[] {
  const name = RESOURCE[node.tagName];
  if (name === undefined || !runs(node)) return [];
  const source = attribute(node, name);
  if (source !== undefined) return [source];
  return node.tagName === 'script' ? loaderUrls(text(node)) : [];
}

/** A parser with scripting enabled reads `<noscript>` as text, so its pixel is parsed separately. */
function requested(node: Element): readonly string[] {
  if (node.tagName !== 'noscript') return addresses(node);
  return parseFragment(text(node)).childNodes.flatMap(child => 'tagName' in child ? addresses(child) : []);
}

export interface TrackerFinding {
  host: string; vendor: string; purpose: string; category: TrackerCategory;
  source: string; decision: HostChoice['choice'];
}

type Page = { html: string; scripts?: readonly DeclaredScript[]; pluginScripts?: readonly DeclaredScript[] };
type Resolution = NonNullable<ReturnType<typeof resolveTracker>>;

function findingsFor({ tracker, categories, decision }: Resolution, source: string): TrackerFinding[] {
  const { host, vendor = tracker.name, purpose = tracker.name } = tracker;
  return categories.map(category => ({ host, vendor, purpose, category, source, decision }));
}

function declarations(scripts: Page['scripts'], source: string, options: TrackerOptions): TrackerFinding[] {
  return validateScripts({ scripts }).scripts.flatMap(script => {
    const resolved = resolveTracker(script, options);
    if (resolved) return findingsFor(resolved, source);
    return (script.consent ?? []).flatMap(category => category === 'necessary' ? [] : [{
      host: '', vendor: 'This site', category, purpose: 'Declared script', source, decision: 'ask' as const,
    }]);
  });
}

function holdsFor(node: Element, options: TrackerOptions, findings?: TrackerFinding[]): TrackerHold[] {
  const source = node.tagName === 'script' && attribute(node, 'src') === undefined ? 'inline' : node.tagName;
  const holds: TrackerHold[] = [];
  for (const src of requested(node)) {
    const resolved = resolveTracker({ src }, options);
    if (!resolved) continue;
    findings?.push(...findingsFor(resolved, source));
    if (resolved.decision !== 'keep') holds.push({
      tracker: resolved.tracker, category: resolved.decision === 'remove' ? '' : resolved.categories[0]!,
    });
  }
  return holds;
}

/** Report decisions without returning inline code or request parameters. No publication checks. */
export function pageConsentFindings({ html, scripts, pluginScripts }: Page, options: TrackerOptions = {}): TrackerFinding[] {
  const findings: TrackerFinding[] = [];
  findHeld(html, options, findings);
  return [...findings, ...declarations(scripts, 'declared', options), ...declarations(pluginScripts, 'plugin', options)];
}

interface Found { start: number; end: number; tag: string; holds: TrackerHold[] }

function reportedTemplate(node: Element): Node[] | undefined {
  if (node.tagName !== 'template' || !('content' in node)) return undefined;
  return attribute(node, 'data-jini-consent-resource') === undefined ? [] : (node as DefaultTreeAdapterMap['template']).content.childNodes.slice().reverse();
}

function placeholder(node: Element): boolean {
  const category = attribute(node, 'data-consent-category') ?? attribute(node, 'data-category');
  if (OPTIONAL.some(value => value === category)) {
    return node.tagName === 'template' || node.tagName === 'iframe' || attribute(node, 'type') === 'text/plain';
  }
  if (node.tagName !== 'iframe' || !attribute(node, 'data-src')) return false;
  const consent = attribute(node, 'data-jini-consent') ?? '[]';
  try {
    const purposes: unknown = JSON.parse(consent);
    return Array.isArray(purposes) && purposes.some(value => OPTIONAL.includes(value));
  } catch { return false; }
}

function heldElement(node: Element, options: TrackerOptions, findings?: TrackerFinding[]): Found | undefined {
  const location = node.sourceCodeLocation;
  if (!location) return;
  const holds = holdsFor(node, options, findings);
  if (holds.length) return { start: location.startOffset, end: location.endOffset, tag: node.tagName, holds };
}

function recordPlaceholder(node: Element, inventory?: { placeholder: boolean }) {
  if (inventory) inventory.placeholder ||= placeholder(node);
}

function templateChildren(node: Element, findings?: TrackerFinding[]) {
  return findings ? reportedTemplate(node) ?? [] : [];
}

function findHeld(html: string, options: TrackerOptions, findings?: TrackerFinding[], inventory?: { placeholder: boolean }): Found[] {
  const nodes: Node[] = [...parse(html, { sourceCodeLocationInfo: true }).childNodes.reverse()];
  const found: Found[] = [];
  while (nodes.length) {
    const node = nodes.pop()!;
    // Authored templates are already inert, and their contents live outside `childNodes`.
    if (!('tagName' in node)) continue;
    recordPlaceholder(node, inventory);
    if (node.tagName === 'template') {
      nodes.push(...templateChildren(node, findings));
    } else {
      const match = heldElement(node, options, findings);
      if (match) found.push(match);
      else nodes.push(...node.childNodes.slice().reverse());
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Wraps every known-tracker tag the owner has not chosen to keep. A removed host stays inert for good and is
 * not listed in `held`. A later call from theme code into a held snippet's global fails until consent.
 * @example holdTrackerTags({ html }, { choices: config.hostChoices })
 * @complexity O(html length + tags × listed hosts). */
export function holdTrackerTags({ html }: { html: string }, options: TrackerOptions = {}): { html: string; held: HeldTracker[] } {
  return wrapTags(html, findHeld(html, options));
}

function wrapTags(html: string, found: Found[]) {
  let result = '';
  let written = 0;
  const held: HeldTracker[] = [];
  for (const { start, end, tag, holds } of found) {
    const categories = new Set(holds.map(item => item.category));
    const category = categories.has('') ? '' : [...categories].join(' ');
    result += `${html.slice(written, start)}<template data-jini-consent-resource data-category="${category}">${html.slice(start, end)}</template>`;
    written = end;
    if (!category) continue;
    for (const item of holds) {
      if (item.category) held.push({ host: item.tracker.host, name: item.tracker.name, category: item.category, tag });
    }
  }
  return { html: result + html.slice(written), held };
}

type Activation = Pick<ConsentConfig, 'enabled' | 'enabledSource' | 'bannerMode' | 'hostChoices'>;

/** Prepare authored HTML before composing document assets. Aggregate hasHeldItems across site pages
 * for the settings reader. Pass an explicit policy to retain the owner's on/off decision. */
export function prepareConsentPage(page: Page & {
  config?: Activation; videoPlaceholder?: boolean; formNeedsConsent?: boolean;
}, { trackers }: Pick<TrackerOptions, 'trackers'> = {}) {
  const config = page.config ?? { enabled: false, enabledSource: 'default' as const };
  const options = { choices: config.hostChoices, trackers };
  const inventory = { placeholder: false };
  const found = page.html ? findHeld(page.html, options, undefined, inventory) : [];
  const result = wrapTags(page.html, found);
  const scripts = validateScripts({ scripts: [...page.scripts ?? [], ...page.pluginScripts ?? []] }).scripts;
  const optional = holdTrackerScripts({ scripts }, options).some(script => script.consent?.some(c => c !== 'necessary'));
  const hasHeldItems = [optional, result.held.length, inventory.placeholder, page.videoPlaceholder, page.formNeedsConsent].some(Boolean);
  const enabled = config.bannerMode !== 'off' && siteConsentEnabled({ config, hasHeldItems });
  const reason = enabled ? undefined : pausedReason(result.held, scripts, options);
  return { ...result, enabled, hasHeldItems, reason };
}

function pausedReason(held: HeldTracker[], scripts: readonly DeclaredScript[], options: TrackerOptions) {
  const paused = scripts.some(script => {
    const item = resolveTracker(script, options);
    return item?.decision === 'ask' && (item.listed || item.explicit);
  });
  if (held.length || paused) {
    return 'Tracking is paused until you choose Keep or turn the banner on.';
  }
  return undefined;
}
