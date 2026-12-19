import type { HtmlRegionScan, ScannedRegion } from '@jini-ai/core/contracts/site/html-region-ports';
import type { CanvasElement, CanvasHtmlPort } from './ports.js';
import { invalid } from './commands/input.js';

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

function textRange({ html, region }: { html: string; region: ScannedRegion }): CanvasElement['text'] {
  const { innerStart, innerEnd, problem, tag } = region;
  if (problem || rawTags.has(tag) || innerEnd < innerStart || html.slice(innerStart, innerEnd).includes('<')) return undefined;
  return { start: innerStart, end: innerEnd };
}

function range({ region, html }: { region: ScannedRegion; html: string }): CanvasElement {
  const { start, innerStart: openEnd, handle } = region;
  if (start < 0 || openEnd <= start || rawTags.has(region.tag)) return { handle, start: -1, openEnd: -1 };
  const text = textRange({ html, region });
  const style = existingStyle({ html, start, end: openEnd });
  return { handle, start, openEnd, ...(text ? { text } : {}), ...(style ? { style } : {}) };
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
