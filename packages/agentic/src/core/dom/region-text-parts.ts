/** One piece of a region read. `exact` text is a field or editor value and keeps its whitespace;
 * `boundary` marks the edge of a block inside an editor. */
export type RegionPart = { readonly text: string; readonly exact: boolean } | { readonly boundary: true };

/** Markup indentation between ordinary elements is layout, not content, so only non-exact runs are
 * collapsed. O(n) over the region's text. */
export function joinRegionParts({ parts }: { parts: readonly RegionPart[] }, _options = {}): string {
  let out = '';
  let loose = '';
  let boundary = false;
  for (const part of parts) {
    if ('boundary' in part) boundary = true;
    else if (!part.exact) loose += part.text;
    else {
      out = appendExact({ out: out + collapseLoose({ out, loose }), boundary, text: part.text });
      loose = '';
      boundary = false;
    }
  }
  return out + collapseLoose({ out, loose }).trimEnd();
}

function collapseLoose({ out, loose }: { out: string; loose: string }): string {
  const collapsed = loose.replace(/\s+/g, ' ');
  return out === '' ? collapsed.trimStart() : collapsed;
}

function appendExact({ out, boundary, text }: { out: string; boundary: boolean; text: string }): string {
  if (text === '') return out;
  const newline = boundary && out !== '' && !out.endsWith('\n') ? '\n' : '';
  return out + newline + text;
}
