import assert from 'node:assert/strict';
import { test } from 'node:test';

import { freeBusy } from '../providers/remote/availability.mjs';
import { createEvent, listEvents, proposeEvent, updateEvent } from '../providers/remote/events.mjs';
import { remoteCalendarTools } from '../providers/remote/tools.mjs';

const token = 'provider-test-token';
const timeMin = '2026-12-19T09:00:00-08:00';
const timeMax = '2026-12-19T13:00:00-08:00';
const window = { timeMin, timeMax, timeZone: 'America/Los_Angeles' };
const event = {
  id: 'abcde', etag: '"version1"', summary: 'Review', start: { dateTime: timeMin },
  end: { dateTime: timeMax }, status: 'confirmed', transparency: 'opaque',
};
const respond = data => Response.json(data);

test('lists expanded timed and all-day events, excluding cancellations and preserving pagination', async () => {
  const allDay = { ...event, id: 'second', start: { date: '2026-12-20', timeZone: 'Asia/Tokyo' },
    end: { date: '2026-12-21' } };
  const result = await listEvents({ ...window, calendarId: 'me@example.org', limit: 2, pageToken: 'next+page' }, {
    token,
    fetch: async (url, options) => {
      assert.equal(url.origin, 'https://www.googleapis.com');
      assert.equal(url.pathname, '/calendar/v3/calendars/me%40example.org/events');
      assert.equal(url.searchParams.get('pageToken'), 'next+page');
      assert.equal(url.searchParams.get('singleEvents'), 'true');
      assert.equal(url.searchParams.get('showDeleted'), 'false');
      assert.equal(url.searchParams.get('maxResults'), '2');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.authorization, 'Bearer ' + token);
      return respond({ timeZone: window.timeZone, items: [event, allDay, { status: 'cancelled' }], nextPageToken: 'page+3' });
    },
  });
  assert.deepEqual(result, {
    calendarId: 'me@example.org', timeZone: window.timeZone, nextPageToken: 'page+3',
    events: [
      { calendarId: 'me@example.org', eventId: 'abcde', etag: '"version1"', title: 'Review',
        start: timeMin, end: timeMax, allDay: false, location: '', status: 'confirmed', transparency: 'opaque' },
      { calendarId: 'me@example.org', eventId: 'second', etag: '"version1"', title: 'Review',
        start: '2026-12-20', end: '2026-12-21', allDay: true, timeZone: 'Asia/Tokyo',
        location: '', status: 'confirmed', transparency: 'opaque' },
    ],
  });
});

test('merges overlaps and clips busy times when calculating common availability', async () => {
  const result = await freeBusy({ ...window, calendarIds: ['primary', 'second', 'second'] }, {
    token, fetch: async (url, options) => {
      assert.equal(url.pathname, '/calendar/v3/freeBusy');
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), {
        ...window, groupExpansionMax: 1, calendarExpansionMax: 2, items: [{ id: 'primary' }, { id: 'second' }],
      });
      return respond({ calendars: {
        'me@example.org': { busy: [{ start: '2026-12-19T08:00:00-08:00', end: '2026-12-19T10:00:00-08:00' }] },
        second: { busy: [{ start: '2026-12-19T09:30:00-08:00', end: '2026-12-19T11:15:00-08:00' }] },
      } });
    },
  });
  assert.equal(result.complete, true);
  assert.deepEqual(result.unavailable, []);
  assert.deepEqual(result.busy.map(span => span.start), [timeMin, '2026-12-19T09:30:00-08:00']);
  assert.deepEqual(result.free, [{ start: '2026-12-19T11:15:00-08:00', end: timeMax, minutes: 105 }]);
});

test('formats remote event and availability responses in a fixed offset', async () => {
  const timeZone = '+02:00';
  const listed = await listEvents({ ...window, timeZone }, { token, fetch: async url => {
    assert.equal(url.searchParams.get('timeZone'), 'UTC');
    return respond({ timeZone: 'UTC', items: [event] });
  } });
  assert.equal(listed.timeZone, timeZone);
  assert.equal(listed.events[0].start, '2026-12-19T19:00:00+02:00');

  const available = await freeBusy({ ...window, timeZone }, { token, fetch: async (_url, options) => {
    assert.equal(JSON.parse(options.body).timeZone, 'UTC');
    return respond({ calendars: { primary: { busy: [] } } });
  } });
  assert.deepEqual(available.free, [{ start: '2026-12-19T19:00:00+02:00', end: '2026-12-19T23:00:00+02:00', minutes: 240 }]);
});

test('writes fixed offsets as explicit timestamps in the provider request', async () => {
  const timeZone = '-08:00';
  const result = await createEvent({
    calendarId: 'primary', eventId: 'abcde', title: 'Review', start: timeMin, end: timeMax, timeZone, sendUpdates: 'none',
  }, { token, fetch: async (_url, options) => {
    const { start, end } = JSON.parse(options.body);
    assert.deepEqual({ start, end }, { start: { dateTime: timeMin }, end: { dateTime: timeMax } });
    return respond(event);
  } });
  assert.equal(result.status, 'created');
});

test('never reports availability for missing, expanded group, or malformed calendars', async () => {
  const result = await freeBusy({ ...window, calendarIds: ['missing', 'group', 'broken'] }, {
    token, fetch: async () => respond({
      calendars: { broken: { busy: [{ start: 'invalid', end: timeMax }] } },
      groups: { group: { calendars: ['someone'] } },
    }),
  });
  assert.equal(result.complete, false);
  assert.deepEqual(result.unavailable, ['missing', 'group', 'broken'].map(calendarId => ({
    calendarId, status: 'Availability unavailable',
  })));
  assert.deepEqual(result.free, []);
});

test('drafts an all-day event, deduplicating attendees and suggesting guest notifications', () => {
  const result = proposeEvent({
    title: '  Team review  ', start: '2026-12-19', end: '2026-12-20', attendees: ['me@example.org', 'me@example.org'],
  }, { uuid: () => 'abcedf00-0000-4000-8000-000000000001' });
  assert.deepEqual(result, {
    status: 'draft', draft: {
      calendarId: 'primary', eventId: 'abcedf00000040008000000000000001', title: 'Team review',
      start: '2026-12-19', end: '2026-12-20', timeZone: undefined, allDay: true, description: undefined,
      location: undefined, attendees: ['me@example.org'], sendUpdates: 'all',
    },
  });
});

test('rejects a timed draft with the wrong offset for its zone', () => {
  assert.throws(() => proposeEvent({ title: 'Review', start: timeMin, end: timeMax, timeZone: 'America/New_York' }),
    /offset in effect/u);
});

test('creates a reviewed event with its proposed ID, time zone, attendees, and send mode', async () => {
  const result = await createEvent({
    calendarId: 'primary', eventId: 'abcde', title: 'Review', start: timeMin, end: timeMax,
    timeZone: window.timeZone, attendees: ['me@example.org'], sendUpdates: 'externalOnly',
  }, {
    token, fetch: async (url, options) => {
      assert.equal(options.method, 'POST');
      assert.equal(url.searchParams.get('sendUpdates'), 'externalOnly');
      assert.deepEqual(JSON.parse(options.body), {
        id: 'abcde', summary: 'Review', start: { dateTime: timeMin, timeZone: window.timeZone },
        end: { dateTime: timeMax, timeZone: window.timeZone }, attendees: [{ email: 'me@example.org' }],
      });
      return respond(event);
    },
  });
  assert.equal(result.status, 'created');
  assert.equal(result.event.eventId, 'abcde');
});

test('uses If-Match for patches and refuses a provider-reported stale event', async () => {
  const input = { calendarId: 'primary', eventId: 'abcde', etag: '"version1"', sendUpdates: 'none', title: 'Revised',
    currentTitle: event.summary, currentStart: event.start.dateTime ?? event.start.date };
  const fetch = async (url, options) => {
    assert.equal(url.pathname, '/calendar/v3/calendars/primary/events/abcde');
    if (options.method === 'GET') return respond({ ...event, etag: '"version1"' });
    assert.equal(options.headers['if-match'], '"version1"');
    assert.equal(options.method, 'PATCH');
    assert.deepEqual(JSON.parse(options.body), { summary: 'Revised' });
    return respond({ ...event, summary: 'Revised', etag: '"version2"' });
  };
  const result = await updateEvent(input, { token, fetch });
  assert.equal(result.status, 'updated');
  assert.equal(result.event.title, 'Revised');
  assert.equal(result.event.etag, '"version2"');
  await assert.rejects(() => updateEvent(input, { token, fetch: async () => new Response(null, { status: 412 }) }), /has changed/u);
  await assert.rejects(() => updateEvent({ ...input, currentTitle: 'Other' }, { token, fetch }), /does not match/u);
  await assert.rejects(() => updateEvent({ ...input, scope: 'series' }, { token, fetch }), /a single event/u);
});

test('a tool argument cannot approve a remote write', async () => {
  const tools = remoteCalendarTools({
    readCredential: () => assert.fail('Refused writes must not read credentials'),
    writeAllowed: () => false,
  });
  const tool = tools.find(tool => tool.name === 'calendar_update_remote_event');
  assert.equal(tool.annotations.readOnlyHint, false);
  assert.deepEqual(await tool.handler({ args: { writeAllowed: true } }), {
    isError: true,
    content: [{ type: 'text', text: 'Approve this calendar write before continuing.' }],
  });
});

test('host approval and credential permit a single patch without exposing the provider token', async () => {
  const tools = remoteCalendarTools({ readCredential: () => token, writeAllowed: () => true });
  const tool = tools.find(tool => tool.name === 'calendar_update_remote_event');
  let requests = 0;
  const reply = await tool.handler({
    args: { calendarId: 'primary', eventId: 'abcde', etag: '"version1"', sendUpdates: 'none', title: 'New title',
      currentTitle: event.summary, currentStart: event.start.dateTime ?? event.start.date },
    ctx: { fetchImpl: async (_url, options) => {
      requests += 1;
      assert.equal(options.headers.authorization, 'Bearer ' + token);
      if (options.method === 'GET') return respond({ ...event, etag: '"version1"' });
      return respond({ ...event, summary: token });
    } },
  });
  assert.equal(requests, 2);
  assert.equal(reply.structuredContent.event.title, '[redacted]');
  assert.doesNotMatch(JSON.stringify(reply), /provider-test-token/u);
});

test('reports sign-in without disclosing tokens or provider bodies', async () => {
  const tools = remoteCalendarTools({ readCredential: () => token, writeAllowed: () => false });
  const tool = tools.find(tool => tool.name === 'calendar_list_remote_events');
  const reply = await tool.handler({ args: window, ctx: { fetchImpl: async () => new Response(token, { status: 401 }) } });
  assert.deepEqual(reply, { content: [], structuredContent: { signInRequired: true } });
});

test('recommends checking for an existing event after an ambiguous retry conflicts', async () => {
  const tools = remoteCalendarTools({ readCredential: () => token, writeAllowed: () => true });
  const tool = tools.find(tool => tool.name === 'calendar_create_remote_event');
  const reply = await tool.handler({
    args: { calendarId: 'primary', eventId: 'abcde', title: 'Review', start: timeMin, end: timeMax, sendUpdates: 'none' },
    ctx: { fetchImpl: async () => new Response('private request', { status: 409 }) },
  });
  assert.deepEqual(reply, {
    isError: true,
    content: [{ type: 'text', text: 'Check whether this event already exists before retrying.' }],
  });
});
