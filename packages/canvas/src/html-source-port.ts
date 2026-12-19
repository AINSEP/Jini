import type { HtmlRegionScan, ScannedRegion } from '@jini-ai/core/contracts/site/html-region-ports';
import type { CanvasElement, CanvasHtmlPort } from './ports.js';
import { invalid } from './commands/input.js';

const rawTags: ReadonlySet<string> = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext', 'template', 'noscript']);

interface OpeningAttribute {
  readonly name: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

// Tokenize the exact opening tag the host parser located, keeping quotes together so a
// style-looking string inside another attribute is not a match.
function openingAttributes({ html, start, end }: { html: string; start: number; end: number }): OpeningAttribute[] {
  const opening = html.slice(start, end);
  const attributeStart = /^<[^\s/>]+/u.exec(opening)?.[0].length;
  if (!attributeStart) return [];
  const attributes: OpeningAttribute[] = [];
  // The host parser has already located one opening tag. Tokenize only that exact span,
  // keeping quotes together so a style-looking string inside another attribute is not a match.
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;
  pattern.lastIndex = attributeStart;
  for (let match = pattern.exec(opening); match; match = pattern.exec(opening)) {
    attributes.push({ name: match[1]!.toLowerCase(), value: match[2] ?? match[3] ?? match[4] ?? '', start: start + match.index, end: start + pattern.lastIndex });
  }
  return attributes;
}

function attributeMap(attributes: readonly OpeningAttribute[]): CanvasElement['attributes'] | undefined {
  if (attributes.length === 0) return undefined;
  const result: Record<string, string> = {};
  for (const row of attributes) result[row.name] ??= row.value;
  return result;
}

function existingStyle(attributes: readonly OpeningAttribute[]): CanvasElement['style'] {
  const style = attributes.find(row => row.name === 'style');
  return style && { start: style.start, end: style.end, value: style.value };
}

function textRange({ html, region }: { html: string; region: ScannedRegion }): CanvasElement['text'] {
  const { innerStart, innerEnd, problem, tag } = region;
  if (problem || rawTags.has(tag) || innerEnd < innerStart || html.slice(innerStart, innerEnd).includes('<')) return undefined;
  return { start: innerStart, end: innerEnd };
}

// Keep inspection metadata available even when the region cannot be edited.
export function inspectionMetadata(tag: string, attributes: CanvasElement['attributes'], innerEnd: number) {
  return { tag, ...(attributes ? { attributes } : {}), ...(innerEnd >= 0 ? { innerEnd } : {}) };
}

function range({ region, html }: { region: ScannedRegion; html: string }): CanvasElement {
  const { start, innerStart: openEnd, innerEnd, handle, tag, problem } = region;
  const located = start >= 0 && openEnd > start;
  const attributes = located ? openingAttributes({ html, start, end: openEnd }) : [];
  const inspect = inspectionMetadata(tag, attributeMap(attributes), innerEnd);
  if (!located || rawTags.has(tag)) return { handle, start: -1, openEnd: -1, ...inspect };
  const text = textRange({ html, region });
  const style = existingStyle(attributes);
  // A problem region has no trustworthy boundary: its closing tag is missing or was recovered.
  const inner = !problem && innerEnd >= openEnd ? { start: openEnd, end: innerEnd } : undefined;
  return { handle, start, openEnd, ...inspect, ...(text ? { text } : {}), ...(style ? { style } : {}), ...(inner ? { inner } : {}) };
}

/** Binds the host's source parser (for example Vibecoding's Node entry) without importing it. */
export function createCanvasHtmlPort({ scan }: {
  readonly scan: (required: { readonly html: string }) => HtmlRegionScan;
}): CanvasHtmlPort {
  return {
    elements: ({ html }) => {
      const { regions, documentProblem } = scan({ html });
      if (documentProblem) invalid('Some published element handles do not have safe source boundaries.');
      return regions.map(region => {
        const element = range({ region, html });
        // Inspection offsets can exist even when the parser recovered an unsafe closing boundary.
        if (element.start < 0 || region.problem || region.innerEnd < element.openEnd) return element;
        return { ...element, inner: { start: element.openEnd, end: region.innerEnd } };
      });
    },
  };
}
