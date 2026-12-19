import type { HtmlRegionScan, ScannedRegion } from '@jini-ai/core/contracts/site/html-region-ports';
import type { CanvasElement, CanvasHtmlPort, CanvasSourceAnalyzer, CanvasSourceNode, CanvasSourceRange } from './ports.js';
import { rejectInput } from './commands/input.js';

const rawTags: ReadonlySet<string> = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext', 'template', 'noscript']);

function existingStyle({ html, start, end }: { html: string; start: number; end: number }): CanvasElement['style'] {
  const opening = html.slice(start, end);
  const attributeStart = /^<[^\s/>]+/u.exec(opening)?.[0].length;
  if (!attributeStart) return undefined;
  // The host parser has already located one opening tag. Tokenize only that exact span,
  // keeping quotes together so a style-looking string inside another attribute is not a match.
  const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;
  attributes.lastIndex = attributeStart;
  for (let match = attributes.exec(opening); match; match = attributes.exec(opening)) {
    if (match[1]?.toLowerCase() !== 'style') continue;
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    return { start: start + match.index, end: start + attributes.lastIndex, value };
  }
  return undefined;
}

function matchingInner(region: ScannedRegion, node: CanvasSourceNode | null | undefined): boolean {
  // No match or more than one node at the opening cannot confirm the scan range.
  if (!node) return false;
  const { inner, outer, opening } = node;
  const sameElement = node.handle === region.handle && node.tag === region.tag;
  const sameBoundary = opening?.end === region.innerStart && outer?.end === region.end;
  return sameElement && sameBoundary && inner?.start === region.innerStart && inner.end === region.innerEnd;
}

function innerRange(region: ScannedRegion, byStart?: ReadonlyMap<number, CanvasSourceNode | null>): CanvasSourceRange | undefined {
  // Inspection offsets can exist even when the parser recovered an unsafe closing boundary.
  if (region.problem || region.innerEnd < region.innerStart) return undefined;
  // Analysis may veto a scan range. Only scan supplies offsets used for handled edits.
  if (byStart && !matchingInner(region, byStart.get(region.start))) return undefined;
  return { start: region.innerStart, end: region.innerEnd };
}

function indexOpenings(nodes: readonly CanvasSourceNode[]): ReadonlyMap<number, CanvasSourceNode | null> {
  const byStart = new Map<number, CanvasSourceNode | null>();
  for (const node of nodes) {
    const start = node.opening?.start;
    // Two tree nodes sharing one opening cannot independently confirm an editable region.
    if (start !== undefined) byStart.set(start, byStart.has(start) ? null : node);
  }
  return byStart;
}

function range({ region, html, byStart }: {
  region: ScannedRegion; html: string; byStart: ReadonlyMap<number, CanvasSourceNode | null> | undefined;
}): CanvasElement {
  const { start, innerStart: openEnd, handle } = region;
  if (start < 0 || openEnd <= start || rawTags.has(region.tag)) return { handle, start: -1, openEnd: -1 };
  const inner = innerRange(region, byStart);
  // Legacy text patches replace only a text span, leaving nested source intact.
  const text = inner && !html.slice(inner.start, inner.end).includes('<') ? inner : undefined;
  const style = existingStyle({ html, start, end: openEnd });
  return { handle, start, openEnd, ...(text ? { text } : {}), ...(style ? { style } : {}), ...(inner ? { inner } : {}) };
}

/** Binds the host's source parser (for example Vibecoding's Node entry) without importing it. */
export function createCanvasHtmlPort({ scan, analyze }: {
  readonly scan: (required: { readonly html: string }) => HtmlRegionScan;
  readonly analyze?: CanvasSourceAnalyzer;
}): CanvasHtmlPort {
  return {
    ...(analyze && { analyze }),
    elements: ({ html }) => {
      const { regions, documentProblem } = scan({ html });
      if (documentProblem) rejectInput('canvas.document.unsafe', 'Some published element handles do not have safe source boundaries.');
      // A scan-only host keeps its existing read and text-edit contract.
      const byStart = analyze && indexOpenings(analyze({ html }).nodes);
      return regions.map(region => range({ region, html, byStart }));
    },
  };
}
