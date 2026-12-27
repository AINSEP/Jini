import { randomUUID } from 'node:crypto';

import { isFixedOffset, timeKind, timeZone } from '../../lib/validate.mjs';
import { CalendarConflict, calendarId as checkId, eventsPath, request } from './http.mjs';
import { eventTiming, inZone, providerZone, range } from './time.mjs';

const fields = 'id,etag,summary,start,end,location,status,transparency';

function eventBounds({ start, end }) {
  const allDay = Boolean(start.date);
  const bounds = { start: start.dateTime ?? start.date, end: end.dateTime ?? end.date, allDay };
  const zone = start.timeZone ?? end.timeZone;
  // A provider can return a zone alongside civil dates. Keep it for a later timed edit.
  if (allDay && zone) bounds.timeZone = zone;
  return bounds;
}

function eventRow(event, calendarId) {
  // The ID and ETag are required to select the event for an optimistic update.
  if (!event?.id || !event.etag || !event.start || !event.end) throw new Error('The provider returned incomplete event data.');
  return {
    calendarId, eventId: event.id, etag: event.etag, title: event.summary ?? '(Untitled event)',
    ...eventBounds(event), location: event.location ?? '', status: event.status,
    transparency: event.transparency,
  };
}

function validPageToken(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 2048;
}

function listQuery({ timeMin, timeMax, timeZone: zone, limit = 20, pageToken }) {
  range(timeMin, timeMax);
  if (zone !== undefined) timeZone(zone);
  // Bind the provider page and preserve its opaque continuation token.
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('Use a page size from 1 to 50.');
  if (pageToken !== undefined && !validPageToken(pageToken)) {
    throw new Error('Use the page token from the previous list call.');
  }
  return {
    timeMin, timeMax, maxResults: String(limit), singleEvents: 'true', showDeleted: 'false',
    orderBy: 'startTime', fields: 'timeZone,nextPageToken,items(' + fields + ')',
    ...(zone === undefined ? {} : { timeZone: providerZone(zone) }), ...(pageToken === undefined ? {} : { pageToken }),
  };
}

function listedEvent(event, calendarId, zone) {
  const row = eventRow(event, calendarId);
  // Dates float on the calendar and must not move when formatting timed events.
  if (!isFixedOffset(zone) || row.allDay) return row;
  return { ...row, start: inZone(Date.parse(row.start), zone), end: inZone(Date.parse(row.end), zone) };
}

export async function listEvents(input, context) {
  const { calendarId = 'primary', timeZone: zone } = input;
  const data = await request({ path: eventsPath(calendarId), query: listQuery(input) }, context);
  const visible = (data.items ?? []).filter(event => event.status !== 'cancelled');
  return { calendarId, timeZone: isFixedOffset(zone) ? zone : data.timeZone,
    events: visible.map(event => listedEvent(event, calendarId, zone)),
    nextPageToken: data.nextPageToken ?? null };
}

function textField(value, label, limit) {
  if (value === undefined) return;
  if (typeof value !== 'string' || value.length > limit) throw new Error('Use a shorter event ' + label + '.');
  return value;
}

function eventText({ title, description, location }, required) {
  const summary = textField(title, 'title', 160)?.trim();
  // An empty title is invalid on creation and when explicitly edited.
  if ((required || title !== undefined) && !summary) throw new Error('Supply an event title.');
  return { summary, description: textField(description, 'description', 1200), location: textField(location, 'location', 240) };
}

function guestAddresses(value = []) {
  if (!Array.isArray(value) || value.length > 20) throw new Error('Supply up to 20 attendee email addresses.');
  const valid = email => typeof email === 'string' && email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(email);
  if (!value.every(valid)) throw new Error('Supply valid attendee email addresses.');
  return [...new Set(value)];
}

function notificationMode(value) {
  if (!['all', 'externalOnly', 'none'].includes(value)) throw new Error('Choose which guests to notify.');
  return value;
}

export function proposeEvent(input, { uuid = randomUUID } = {}) {
  const { calendarId = 'primary', start, end, timeZone: zone } = input;
  checkId(calendarId);
  const { summary: title, description, location } = eventText(input, true);
  const timing = eventTiming(input);
  const attendees = guestAddresses(input.attendees);
  const sendUpdates = notificationMode(input.sendUpdates ?? (attendees.length ? 'all' : 'none'));
  return { status: 'draft', draft: { calendarId, eventId: uuid().replaceAll('-', ''), title, start, end,
    timeZone: zone, allDay: Boolean(timing.start.date), description, location, attendees, sendUpdates } };
}

export async function createEvent(input, context) {
  const { calendarId, eventId, sendUpdates } = input;
  // Reuse the proposed ID so retrying a reviewed create cannot duplicate the event.
  if (typeof eventId !== 'string' || !/^[0-9a-v]{5,64}$/u.test(eventId)) throw new Error('Use the proposed event ID.');
  const attendees = guestAddresses(input.attendees).map(email => ({ email }));
  const body = { id: eventId, ...eventText(input, true), ...eventTiming(input), attendees };
  const query = { sendUpdates: notificationMode(sendUpdates), fields };
  const event = await request({ path: eventsPath(calendarId), query, method: 'POST', body }, context);
  return { status: 'created', event: eventRow(event, calendarId) };
}

function changedFields(input) {
  const changes = eventText(input, false);
  // Time edits replace both bounds so the provider never receives a partial time range.
  if (input.start !== undefined || input.end !== undefined || input.timeZone !== undefined) {
    Object.assign(changes, eventTiming(input));
  }
  if (Object.values(changes).every(value => value === undefined)) throw new Error('Supply at least one event change.');
  return changes;
}

const scopes = { occurrence: 'one occurrence of a repeating event', series: 'a whole repeating series', event: 'a single event' };

function sameEvent(found, { currentTitle, currentStart }) {
  try {
    // A list can format the same instant with a different offset than the provider's detail response.
    return found.title === currentTitle && timeKind(found.start) === timeKind(currentStart)
      && Date.parse(found.start) === Date.parse(currentStart);
  } catch {
    return false;
  }
}

// The caller must name the event, and say how far a change to a repeating one reaches.
async function confirmTarget(path, input, context) {
  const data = await request({ path, query: { fields: fields + ',recurrence,recurringEventId' } }, context);
  const found = eventRow(data, input.calendarId);
  if (found.etag !== input.etag) throw new CalendarConflict('The event has changed. List it again before updating.');
  if (!sameEvent(found, input)) {
    throw new CalendarConflict('currentTitle or currentStart does not match this event, so nothing was changed. List it again.');
  }
  const scope = data.recurringEventId ? 'occurrence' : data.recurrence ? 'series' : 'event';
  if ((input.scope ?? 'event') !== scope) {
    throw new CalendarConflict(`This eventId is ${scopes[scope]}. Pass scope "${scope}" to change it. Nothing was changed.`);
  }
}

export async function updateEvent(input, context) {
  const { calendarId, eventId, etag, sendUpdates } = input;
  if (typeof etag !== 'string' || !/^"[\x21\x23-\x7e]{1,160}"$/u.test(etag)) throw new Error('Use the current ETag from the event listing.');
  const query = { sendUpdates: notificationMode(sendUpdates), fields };
  const path = eventsPath(calendarId, checkId(eventId));
  const body = changedFields(input);
  await confirmTarget(path, input, context);
  const event = await request({ path, query, method: 'PATCH', body, etag }, context);
  return { status: 'updated', event: eventRow(event, calendarId) };
}
