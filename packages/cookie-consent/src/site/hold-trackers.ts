/** @file Holds pasted tracking tags in authored HTML until consent. Each matching element is wrapped, bytes
 * unchanged, in the inert `<template>` the consent client already activates. Nothing else in the page is
 * changed, reordered or serialized again. The host calls this while building a page; nothing calls it implicitly. */
import { parse, parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { trackerHold, type HostChoices, type TrackerCategory, type TrackerHold } from '../contracts/trackers.js';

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
  if (node.tagName === 'script') return SCRIPT_TYPES.includes((attribute(node, 'type') ?? '').toLowerCase());
  if (node.tagName !== 'link') return true;
  return (attribute(node, 'rel') ?? '').toLowerCase().split(/\s+/).some(rel => FETCHING_RELS.includes(rel));
}

const text = (node: Element) => node.childNodes.map(child => 'value' in child ? child.value : '').join('');

/** The addresses an element would request: its resource attribute, or the loader URLs an inline script names. */
function addresses(node: Element): readonly string[] {
  const name = RESOURCE[node.tagName];
  if (name === undefined || !runs(node)) return [];
  const source = attribute(node, name);
  if (source !== undefined) return [source];
  return node.tagName === 'script' ? text(node).replaceAll('\\/', '/').match(LOADER_URL) ?? [] : [];
}

/** A parser with scripting enabled reads `<noscript>` as text, so its pixel is parsed separately. */
function requested(node: Element): readonly string[] {
  if (node.tagName !== 'noscript') return addresses(node);
  return parseFragment(text(node)).childNodes.flatMap(child => 'tagName' in child ? addresses(child) : []);
}

function holdFor(node: Element, choices: HostChoices | undefined): TrackerHold | null {
  for (const src of requested(node)) {
    const hold = trackerHold({ src }, { choices });
    if (hold) return hold;
  }
  return null;
}

interface Found { start: number; end: number; tag: string; hold: TrackerHold }

function findHeld(html: string, choices: HostChoices | undefined): Found[] {
  const nodes: Node[] = [...parse(html, { sourceCodeLocationInfo: true }).childNodes];
  const found: Found[] = [];
  while (nodes.length) {
    const node = nodes.pop()!;
    // Authored templates are already inert, and their contents live outside `childNodes`.
    if (!('tagName' in node) || node.tagName === 'template') continue;
    const location = node.sourceCodeLocation;
    const hold = location ? holdFor(node, choices) : null;
    if (hold) found.push({ start: location!.startOffset, end: location!.endOffset, tag: node.tagName, hold });
    else nodes.push(...node.childNodes);
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Wraps every known-tracker tag the owner has not chosen to keep. A removed host stays inert for good and is
 * not listed in `held`. A later call from theme code into a held snippet's global fails until consent.
 * @example holdTrackerTags({ html }, { choices: config.hostChoices })
 * @complexity O(html length + tags × listed hosts). */
export function holdTrackerTags({ html }: { html: string }, { choices }: { choices?: HostChoices | undefined } = {}): { html: string; held: HeldTracker[] } {
  const found = findHeld(html, choices);
  let result = '';
  let written = 0;
  const held: HeldTracker[] = [];
  for (const { start, end, tag, hold: { tracker, category } } of found) {
    result += `${html.slice(written, start)}<template data-jini-consent-resource data-category="${category}">${html.slice(start, end)}</template>`;
    written = end;
    if (category !== '') held.push({ host: tracker.host, name: tracker.name, category, tag });
  }
  return { html: result + html.slice(written), held };
}
