export function openWindows(busy, window) {
  const free = [];
  let cursor = window.start;
  for (const span of busy.toSorted((a, b) => a.start - b.start)) {
    if (span.start > cursor) free.push({ start: cursor, end: span.start });
    cursor = Math.max(cursor, span.end);
  }
  if (cursor < window.end) free.push({ start: cursor, end: window.end });
  return free;
}

export function mergeBusy(busy) {
  const merged = [];
  for (const span of busy.toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    // Touching busy blocks leave no available instant between them.
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}

export function formatSpan({ start, end }) {
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}
