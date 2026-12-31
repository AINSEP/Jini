/** @file Holds pasted tracking tags in authored HTML until consent. Each matching element is wrapped, bytes
 * unchanged, in the inert `<template>` the consent client already activates. Nothing else in the page is
 * changed, reordered or serialized again. The host calls this while building a page; nothing calls it implicitly. */
import { tokenizer, tokTypes } from 'acorn';
import { parse, parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { trackerHold, type TrackerOptions, type TrackerCategory, type TrackerHold } from '../contracts/trackers.js';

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
  } catch {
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

function holdsFor(node: Element, options: TrackerOptions): TrackerHold[] {
  return requested(node).flatMap(src => trackerHold({ src }, options) ?? []);
}

interface Found { start: number; end: number; tag: string; holds: TrackerHold[] }

function findHeld(html: string, options: TrackerOptions): Found[] {
  const nodes: Node[] = [...parse(html, { sourceCodeLocationInfo: true }).childNodes];
  const found: Found[] = [];
  while (nodes.length) {
    const node = nodes.pop()!;
    // Authored templates are already inert, and their contents live outside `childNodes`.
    if (!('tagName' in node) || node.tagName === 'template') continue;
    const location = node.sourceCodeLocation;
    const holds = location ? holdsFor(node, options) : [];
    if (holds.length) found.push({ start: location!.startOffset, end: location!.endOffset, tag: node.tagName, holds });
    else nodes.push(...node.childNodes);
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Wraps every known-tracker tag the owner has not chosen to keep. A removed host stays inert for good and is
 * not listed in `held`. A later call from theme code into a held snippet's global fails until consent.
 * @example holdTrackerTags({ html }, { choices: config.hostChoices })
 * @complexity O(html length + tags × listed hosts). */
export function holdTrackerTags({ html }: { html: string }, options: TrackerOptions = {}): { html: string; held: HeldTracker[] } {
  const found = findHeld(html, options);
  let result = '';
  let written = 0;
  const held: HeldTracker[] = [];
  for (const { start, end, tag, holds } of found) {
    const categories = new Set(holds.map(item => item.category));
    const category = categories.has('') ? '' : [...categories].join(' ');
    result += `${html.slice(written, start)}<template data-jini-consent-resource data-category="${category}">${html.slice(start, end)}</template>`;
    written = end;
    if (category) for (const item of holds) {
      if (item.category) held.push({ host: item.tracker.host, name: item.tracker.name, category: item.category, tag });
    }
  }
  return { html: result + html.slice(written), held };
}
