import { freeBusy } from './availability.mjs';
import { createEvent, listEvents, proposeEvent, updateEvent } from './events.mjs';
import { CalendarConflict, CalendarSignInRequired } from './http.mjs';

const date = { type: 'string', description: 'RFC 3339 time with seconds and an explicit UTC offset.' };
const eventTime = { type: 'string', description: 'RFC 3339 with an offset, or an all-day date with exclusive end.' };
const calendarId = { type: 'string', description: 'Calendar ID or primary.' };
const timeZone = { type: 'string', description: 'An IANA time zone or a fixed UTC offset such as +02:00.' };
const window = { timeMin: date, timeMax: date, timeZone };
const sendUpdates = { type: 'string', enum: ['all', 'externalOnly', 'none'] };
const text = {
  title: { type: 'string', maxLength: 160 },
  description: { type: 'string', maxLength: 1200 },
  location: { type: 'string', maxLength: 240 },
};
const editable = { ...text, start: eventTime, end: eventTime, timeZone };
const draft = {
  calendarId, ...editable, sendUpdates,
  attendees: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 254 } },
};
const schema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });

function failure(message) {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

function sanitize(value, token) {
  // Re-encode individual JSON strings so token redaction also covers object keys.
  return JSON.stringify(value).replace(/"(?:[^"\\]|\\.)*"/gu, literal =>
    JSON.stringify(JSON.parse(literal).replaceAll(token, '[redacted]')));
}

function success(value, token) {
  const json = token ? sanitize(value, token) : JSON.stringify(value);
  // The host's RPC result is bounded independently of the provider response stream.
  if (Buffer.byteLength(json) > 12_000) return failure('Use a smaller calendar page or time range.');
  return { content: [], structuredContent: JSON.parse(json) };
}

function approvedHandler({ name, run, access, readCredential, writeAllowed }) {
  return async ({ args, ctx }) => {
    if (access === 'draft') return success(run(args));
    // Approval comes from the scoped host grant, never from arguments supplied by the caller.
    if (access === 'write' && !writeAllowed(name)) return failure('Approve this calendar write before continuing.');
    const token = readCredential();
    if (typeof token !== 'string' || !/^[\x21-\x7e]{1,16000}$/u.test(token)) return success({ signInRequired: true });
    try {
      const result = await run(args, { token, signal: ctx.signal, fetch: ctx.fetchImpl });
      return success(result, token);
    } catch (error) {
      if (error instanceof CalendarSignInRequired) return success({ signInRequired: true });
      // These messages describe reviewed concurrency problems using fixed text.
      if (error instanceof CalendarConflict) return failure(error.message);
      // Transport or parse failures can carry a request URL, provider data, or credentials.
      return failure('The calendar request failed. Check the arguments and calendar connection.');
    }
  };
}

function defineTool(definition, ports) {
  const { access, run, ...tool } = definition;
  return {
    ...tool,
    argumentNormalization: { schemaInput: true },
    annotations: { readOnlyHint: access !== 'write', openWorldHint: access !== 'draft' },
    handler: approvedHandler({ name: tool.name, run, access, ...ports }),
  };
}

/** Build the remote calendar's MCP surface with the host-controlled credential and approval ports. */
export function remoteCalendarTools(ports) {
  return [
    {
      name: 'calendar_list_remote_events', description: 'List expanded remote calendar occurrences and the next page token.\nUse when: You need to see scheduled events in a time window, or obtain an eventId and current etag before updating an event.\nDon\'t use when: You want open time slots across multiple calendars — use calendar_remote_free_busy instead. To prepare or save an event, use calendar_propose_remote_event or calendar_create_remote_event.\nArguments: timeMin and timeMax are required RFC 3339 timestamps with seconds and an explicit UTC offset. calendarId defaults to \'primary\'; timeZone is an optional IANA zone; limit defaults to 20 (1-50); pageToken continues from a previous nextPageToken.\nReturns: { calendarId, timeZone, events: [{ calendarId, eventId, etag, title, start, end, allDay, location, status, transparency }], nextPageToken } (null when no more pages), or { signInRequired: true } when the calendar credential is missing or expired.\nSide effects: None — read-only remote query.\nFails when: Response exceeds 12,000 bytes (`Use a smaller calendar page or time range.`); HTTP 412 reports `The event has changed. List it again before updating.` Other provider or transport errors and invalid arguments report `The calendar request failed. Check the arguments and calendar connection.`.\nKeywords: list events, schedule, calendar agenda, upcoming meetings\nExample requests: "What is on my calendar this week?", "Show my meetings tomorrow afternoon."',
      inputSchema: schema({ calendarId, ...window, limit: { type: 'integer', minimum: 1, maximum: 50 },
        pageToken: { type: 'string', maxLength: 2048 } }, ['timeMin', 'timeMax']),
      access: 'read', run: listEvents,
    },
    {
      name: 'calendar_remote_free_busy', description: 'Find common available times across remote calendars in a time zone.\nUse when: You need busy intervals and shared open windows across one to ten calendars for scheduling.\nDon\'t use when: You need event titles, locations, eventIds, or ETags — use calendar_list_remote_events instead.\nArguments: timeMin and timeMax are required RFC 3339 timestamps with seconds and an explicit UTC offset; timeZone is a required IANA time zone. calendarIds defaults to [\'primary\'] and accepts 1-10 calendar IDs.\nReturns: { timeZone, start, end, complete, busy, unavailable, free } where free lists common open windows with minutes only when complete is true, or { signInRequired: true } when the calendar credential is missing or expired.\nSide effects: None — read-only remote query.\nFails when: Response exceeds 12,000 bytes (`Use a smaller calendar page or time range.`); HTTP 412 reports `The event has changed. List it again before updating.` Other provider or transport errors and invalid arguments report `The calendar request failed. Check the arguments and calendar connection.`.\nKeywords: availability, free busy, open slots, find meeting time\nExample requests: "When am I free tomorrow afternoon?", "Find an open time for both calendars on Friday."',
      inputSchema: schema({ ...window, calendarIds: { type: 'array', minItems: 1, maxItems: 10, items: calendarId } },
        ['timeMin', 'timeMax', 'timeZone']),
      access: 'read', run: freeBusy,
    },
    {
      name: 'calendar_propose_remote_event', description: 'Prepare a calendar event draft for review without making a remote request.\nUse when: You want to validate event fields and generate an idempotent eventId and reviewable draft before asking for approval to create the event.\nDon\'t use when: The draft has already been reviewed and approved to save — use calendar_create_remote_event instead. To modify an existing event, use calendar_update_remote_event.\nArguments: title (non-empty, up to 160 chars), start, and end (RFC 3339 with offset, or all-day dates with exclusive end) are required. calendarId defaults to \'primary\'; optional description (up to 1200 chars), location (up to 240 chars), timeZone (IANA), attendees (up to 20 emails), and sendUpdates (\'all\', \'externalOnly\', or \'none\'; defaults to \'all\' when attendees are present, else \'none\').\nReturns: { status: \'draft\', draft: { calendarId, eventId, title, start, end, timeZone, allDay, description, location, attendees, sendUpdates } }. Pass the writable draft fields including eventId to calendar_create_remote_event. Omit allDay, which is a display field.\nSide effects: None — local validation only; makes no network request and creates nothing on the remote calendar.\nFails when: Response exceeds 12,000 bytes (`Use a smaller calendar page or time range.`); throws Error on invalid calendarId (`Use a valid calendar or event ID.`), title (`Supply an event title.` / `Use a shorter event title.`), description/location length, attendees (`Supply up to 20 attendee email addresses.` / `Supply valid attendee email addresses.`), sendUpdates (`Choose which guests to notify.`), or invalid timing.\nKeywords: draft event, propose meeting, prepare invite, preview calendar event\nExample requests: "Draft a calendar invite for Friday at 2pm with Sam.", "Prepare a lunch event for tomorrow so I can review it."',
      inputSchema: schema(draft, ['title', 'start', 'end']),
      access: 'draft', run: proposeEvent,
    },
    {
      name: 'calendar_create_remote_event', description: 'Create a reviewed calendar event on the remote calendar and optionally notify guests.\nUse when: A draft from calendar_propose_remote_event has been reviewed and host-approved, and you are ready to save the new event.\nDon\'t use when: You have not yet prepared a draft with an eventId — use calendar_propose_remote_event first. To edit an existing event, use calendar_update_remote_event instead.\nArguments: calendarId, eventId (the 5-64 char [0-9a-v] id from calendar_propose_remote_event), title, start, end, and sendUpdates (\'all\', \'externalOnly\', or \'none\') are required; optional description, location, timeZone, and attendees (up to 20 emails).\nReturns: { status: \'created\', event: { calendarId, eventId, etag, title, start, end, allDay, location, status, transparency } }, or { signInRequired: true } when the calendar credential is missing or expired.\nSide effects: Creates an event on the remote calendar and may email invitations to attendees depending on sendUpdates. Requires host write approval.\nFails when: Missing host approval (`Approve this calendar write before continuing.`); CalendarConflict on HTTP 409 (`Check whether this event already exists before retrying.`) or HTTP 412 (`The event has changed. List it again before updating.`); oversized response (`Use a smaller calendar page or time range.`); invalid arguments, network error, or other HTTP failure (`The calendar request failed. Check the arguments and calendar connection.`).\nKeywords: create event, add to calendar, schedule meeting, book invite\nExample requests: "Go ahead and add that meeting to my calendar.", "Create the approved event and notify the guests."',
      inputSchema: schema({ ...draft, eventId: { type: 'string' } }, ['calendarId', 'eventId', 'title', 'start', 'end', 'sendUpdates']),
      access: 'write', run: createEvent,
    },
    {
      name: 'calendar_update_remote_event', description: 'Apply approved changes to one existing remote calendar event using its current ETag.\nUse when: You have an eventId and current etag from calendar_list_remote_events and host approval to modify an existing event.\nDon\'t use when: You are creating a new event — use calendar_propose_remote_event and calendar_create_remote_event instead. If you do not have the current etag, call calendar_list_remote_events first.\nArguments: calendarId, eventId, etag (quoted ETag from the event listing), currentTitle and currentStart (the title and start as listed), and sendUpdates (\'all\', \'externalOnly\', or \'none\') are required; scope is \'occurrence\' for one date of a repeating event or \'series\' for all of it; plus at least one changed field among title, description, location, start, end, or timeZone (time edits require valid start/end bounds).\nReturns: { status: \'updated\', event: { calendarId, eventId, etag, title, start, end, allDay, location, status, transparency } }, or { signInRequired: true } when the calendar credential is missing or expired.\nSide effects: Modifies the existing remote calendar event (with optimistic concurrency via If-Match) and may notify attendees depending on sendUpdates. Requires host write approval.\nFails when: Missing host approval (`Approve this calendar write before continuing.`); CalendarConflict on HTTP 412 (`The event has changed. List it again before updating.`); oversized response (`Use a smaller calendar page or time range.`); invalid arguments, no changed fields, network error, or other HTTP failure (`The calendar request failed. Check the arguments and calendar connection.`).\nKeywords: update event, reschedule meeting, edit calendar, change time\nExample requests: "Move tomorrow\'s design review to 3pm.", "Update the location of Friday\'s meeting."',
      inputSchema: schema({ calendarId, eventId: { type: 'string' }, etag: { type: 'string' },
        currentTitle: { type: 'string', description: 'Title as listed, before this change.' },
        currentStart: { type: 'string', description: 'Start as listed, before this change.' },
        scope: { type: 'string', enum: ['occurrence', 'series', 'event'], description: 'Required for a repeating event.' },
        ...editable, sendUpdates }, ['calendarId', 'eventId', 'etag', 'currentTitle', 'currentStart', 'sendUpdates']),
      access: 'write', run: updateEvent,
    },
  ].map(definition => defineTool(definition, ports));
}
