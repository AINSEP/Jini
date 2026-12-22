import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCalendarFragment } from '../ui/fragment.mjs';

const today = '2026-12-21';
const timeZone = 'America/Los_Angeles';

function details(event) {
  const html = renderCalendarFragment({
    today, timeZone, locale: 'en-GB', events: [{ id: 'event', title: 'Event', ...event }],
    selected: 'event', mode: 'details',
  });
  return /<h3>Event<\/h3>\s*<div>([^<]*)<\/div>/u.exec(html)?.[1];
}

test('formats timed event details in the user locale and event time zone', () => {
  assert.equal(details({
    start: '2026-12-21T17:00:00.000Z', end: '2026-12-21T18:00:00.000Z', timeZone: 'America/New_York',
  }), '21 Dec 2026, 12:00 – 21 Dec 2026, 13:00');
});

test('keeps all-day dates in a zone west of UTC and shows the last included day', () => {
  assert.equal(details({ allDay: true, start: today, end: '2026-12-24', timeZone }),
    '21 Dec 2026 – 23 Dec 2026');
  assert.equal(details({ allDay: true, start: today, end: '2026-12-22', timeZone }), '21 Dec 2026');
});
