const base = 'https://www.googleapis.com/calendar/v3/';
const maxResponseBytes = 1_000_000;

export class CalendarSignInRequired extends Error {}
export class CalendarConflict extends Error {}

export function calendarId(value) {
  // Keep IDs as a single path component, including after URL dot-segment normalization.
  if (typeof value !== 'string' || !/^[\w@.+#%=-]{1,512}$/u.test(value) || value === '.' || value === '..') {
    throw new Error('Use a valid calendar or event ID.');
  }
  return value;
}

export function eventsPath(id, eventId) {
  const collection = 'calendars/' + encodeURIComponent(calendarId(id)) + '/events';
  return eventId === undefined ? collection : collection + '/' + encodeURIComponent(calendarId(eventId));
}

function statusError(status, creating) {
  if (status === 401) return new CalendarSignInRequired('Sign in to the calendar provider.');
  // A retried create may have succeeded before the connection failed.
  if (status === 409 && creating) return new CalendarConflict('Check whether this event already exists before retrying.');
  // Never silently overwrite a concurrent edit.
  if (status === 412) return new CalendarConflict('The event has changed. List it again before updating.');
  return new Error('The calendar provider returned HTTP ' + status + '.');
}

async function readResponse(body) {
  const reader = body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      // Bound streamed responses even when Content-Length is absent.
      if (bytes > maxResponseBytes) throw new Error('Use a smaller calendar page or time range.');
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    // Cleanup must preserve the read outcome even if the provider fails to cancel.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** @returns {RequestInit} */
function requestOptions({ method, body, etag, signal, token }) {
  const headers = { accept: 'application/json', authorization: 'Bearer ' + token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (etag !== undefined) headers['if-match'] = etag;
  const timeout = AbortSignal.timeout(8000);
  return {
    method, headers, body: JSON.stringify(body),
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  };
}

export async function request({ path, query, method = 'GET', body, etag }, { token, signal, fetch = globalThis.fetch }) {
  // Concatenate the operation path so an absolute-looking value cannot replace the provider origin.
  const url = new URL(base + path);
  url.search = new URLSearchParams(query).toString();
  const response = await fetch(url, requestOptions({ method, body, etag, signal, token }));
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw statusError(response.status, method === 'POST' && body?.id !== undefined);
  }
  return readResponse(response.body);
}
