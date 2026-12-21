export type PageSpan = { top: number; height: number };

/** Locate a page at a position, assigning the gap before a page to the preceding page. */
export function pageAt(count: number, position: number, span: (page: number) => PageSpan) {
  let lo = 1;
  let hi = count;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (span(mid).top <= position) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function pdfScrollWindow({ count, top, height, total, span }: {
  count: number; top: number; height: number; total: number; span: (page: number) => PageSpan;
}) {
  const bottom = top + height;
  const end = total > height && bottom >= total - 2;
  const current = end ? count : pageAt(count, top + Math.min(height / 4, 96), span);
  return {
    current,
    start: Math.max(1, pageAt(count, top, span) - 1),
    end: Math.min(count, pageAt(count, bottom, span) + 1),
  };
}
