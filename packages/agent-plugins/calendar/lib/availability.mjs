import { mergeBusy, openWindows } from './intervals.mjs';
import { dayStartMs } from './range.mjs';
import { defaultMaxOccurrences, expandOccurrences } from './recurrence.mjs';

function localMidnight(zone) {
  const days = new Map();
  return day => {
    // Floating dates share the requested zone, so each local midnight is resolved only once.
    if (!days.has(day)) days.set(day, dayStartMs(Date.parse(day), zone));
    return days.get(day);
  };
}

function busySpan({ start, end, allDay }, window, midnight) {
  const toMs = allDay ? midnight : Date.parse;
  return { start: Math.max(toMs(start), window.start), end: Math.min(toMs(end), window.end) };
}

export async function workspaceAvailability({ store, range, signal }) {
  let complete = true;
  const onSkipped = () => { complete = false; };
  const window = { start: Date.parse(range.start), end: Date.parse(range.end) };
  const midnight = localMidnight(range.timeZone);
  const spans = [];
  const events = await store.listByRange({ ...range, signal, onSkipped });
  signal?.throwIfAborted();
  for (const event of events) {
    const rows = expandOccurrences({ event, range, signal, maxOccurrences: defaultMaxOccurrences + 1 });
    // Probe for truncation so a densely repeating series cannot create a false opening.
    if (rows.length > defaultMaxOccurrences) complete = false;
    for (const row of rows) {
      const span = busySpan(row, window, midnight);
      // All-day rows may touch the date window without contributing time to the requested instant window.
      if (span.start < span.end) spans.push(span);
    }
  }
  const busy = mergeBusy(spans);
  return { window, busy, complete, free: complete ? openWindows(busy, window) : [] };
}
