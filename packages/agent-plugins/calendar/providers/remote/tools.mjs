import { freeBusy } from './availability.mjs';
import { createEvent, listEvents, proposeEvent, updateEvent } from './events.mjs';
import { CalendarConflict, CalendarSignInRequired } from './http.mjs';

const date = { type: 'string', description: 'RFC 3339 time with seconds and an explicit UTC offset.' };
const eventTime = { type: 'string', description: 'RFC 3339 with an offset, or an all-day date with exclusive end.' };
const calendarId = { type: 'string', description: 'Calendar ID or primary.' };
const timeZone = { type: 'string', description: 'IANA time zone.' };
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
      name: 'calendar_list_remote_events', description: 'List expanded calendar occurrences and the next page token.',
      inputSchema: schema({ calendarId, ...window, limit: { type: 'integer', minimum: 1, maximum: 50 },
        pageToken: { type: 'string', maxLength: 2048 } }, ['timeMin', 'timeMax']),
      access: 'read', run: listEvents,
    },
    {
      name: 'calendar_remote_free_busy', description: 'Find common available times across calendars in a time zone.',
      inputSchema: schema({ ...window, calendarIds: { type: 'array', minItems: 1, maxItems: 10, items: calendarId } },
        ['timeMin', 'timeMax', 'timeZone']),
      access: 'read', run: freeBusy,
    },
    {
      name: 'calendar_propose_remote_event', description: 'Prepare a calendar event draft for review without making a remote request.',
      inputSchema: schema(draft, ['title', 'start', 'end']),
      access: 'draft', run: proposeEvent,
    },
    {
      name: 'calendar_create_remote_event', description: 'Create a reviewed calendar event and optionally notify guests.',
      inputSchema: schema({ ...draft, eventId: { type: 'string' } }, ['calendarId', 'eventId', 'title', 'start', 'end', 'sendUpdates']),
      access: 'write', run: createEvent,
    },
    {
      name: 'calendar_update_remote_event', description: 'Apply approved changes to one event using its current ETag.',
      inputSchema: schema({ calendarId, eventId: { type: 'string' }, etag: { type: 'string' }, ...editable, sendUpdates },
        ['calendarId', 'eventId', 'etag', 'sendUpdates']),
      access: 'write', run: updateEvent,
    },
  ].map(definition => defineTool(definition, ports));
}
