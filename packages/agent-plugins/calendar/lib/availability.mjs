import { check } from './validate.mjs';
import { formatSpan, mergeBusy, openWindows } from './intervals.mjs';
import { dayStartMs } from './range.mjs';
import { defaultMaxOccurrences, expandOccurrences } from './recurrence.mjs';

function localMidnight(zone, clock) {
  const days = new Map();
  return day => {
    // Floating dates share the requested zone, so each local midnight is resolved only once.
    if (!days.has(day)) days.set(day, clock ? clock.midnight(day, zone) : dayStartMs(Date.parse(day), zone));
    return days.get(day);
  };
}

function busySpan({ start, end, allDay }, window, midnight) {
  const toMs = allDay ? midnight : Date.parse;
  return { start: Math.max(toMs(start), window.start), end: Math.min(toMs(end), window.end) };
}

async function visitOccurrences({ store, range, signal, clock }, visit, limit = defaultMaxOccurrences + 1) {
  let complete = true;
  const onSkipped = () => { complete = false; };
  const events = await store.listByRange({ ...range, signal, onSkipped });
  signal?.throwIfAborted();
  for (const event of events) {
    const rows = expandOccurrences({ event, range, signal, clock, maxOccurrences: defaultMaxOccurrences + 1 });
    // Probe for truncation so a densely repeating series cannot create a false opening.
    if (rows.length > defaultMaxOccurrences) complete = false;
    for (const row of rows.slice(0, limit)) visit(row);
  }
  return complete;
}

export async function workspaceOccurrences(query) {
  const midnight = localMidnight(query.range.timeZone, query.clock);
  const start = row => row.allDay ? midnight(row.start) : Date.parse(row.start);
  const events = [];
  const complete = await visitOccurrences(query, row => events.push(row), defaultMaxOccurrences);
  events.sort((a, b) => start(a) - start(b));
  return { events, complete };
}

export async function workspaceAvailability(query) {
  const { range, clock } = query;
  const window = { start: Date.parse(range.start), end: Date.parse(range.end) };
  const midnight = localMidnight(range.timeZone, clock);
  const spans = [];
  const complete = await visitOccurrences(query, row => {
    const span = busySpan(row, window, midnight);
    // All-day rows may touch the date window without contributing time to the requested instant window.
    if (span.start < span.end) spans.push(span);
  });
  const busy = mergeBusy(spans);
  return { window, busy, complete, free: complete ? openWindows(busy, window) : [] };
}

export async function workspaceFreeBusy(query) {
  const { window, busy, free, complete } = await workspaceAvailability(query);
  const range = { ...formatSpan(window), timeZone: query.range.timeZone };
  return { range, complete, busy: busy.map(formatSpan), free: free.map(formatSpan) };
}

function slotsIn(free, duration, limit) {
  const slots = [];
  for (const span of free) {
    for (let start = span.start; start + duration <= span.end; start += duration) {
      slots.push(formatSpan({ start, end: start + duration }));
      // Return the earliest non-overlapping options without filling the whole range.
      if (slots.length === limit) return slots;
    }
  }
  return slots;
}

export async function workspaceSlots(query, input) {
  const { durationMinutes, limit = 5 } = input;
  check(Number.isSafeInteger(durationMinutes) && durationMinutes >= 1);
  check(Number.isInteger(limit) && limit >= 1 && limit <= 200);
  const { window, free, complete } = await workspaceAvailability(query);
  const range = { ...formatSpan(window), timeZone: query.range.timeZone };
  return { range, complete, slots: slotsIn(free, durationMinutes * 60_000, limit) };
}
