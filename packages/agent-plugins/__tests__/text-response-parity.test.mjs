import assert from 'node:assert/strict';
import { test } from 'node:test';
import jobs from '../apply-to-jobs/feed.mjs';
import { request as calendar } from '../calendar/providers/remote/http.mjs';
import { getForecast } from '../weather/forecast.mjs';
import { tokenSearch } from '../web-search/providers.mjs';
import { fetchAudio } from '../whatsapp/audio.mjs';

const signal = new AbortController().signal;

const readers = [
  {
    name: 'job feed',
    limit: 2_000_000,
    json: { jobs: [] },
    read: response => jobs.invoke({
      input: { board: 'example' }, signal, capabilities: { http: { fetch: async () => response } },
    }),
    check: result => assert.deepEqual(result.items, []),
  },
  {
    name: 'calendar',
    limit: 1_000_000,
    json: { items: [] },
    read: response => calendar(
      { path: 'calendars/example/events', body: undefined, etag: undefined, query: undefined },
      { token: 'fixture', signal, fetch: async () => response },
    ),
    check: result => assert.deepEqual(result.items, []),
  },
  {
    name: 'forecast',
    limit: 1_000_000,
    json: { results: [{ name: 'Example', latitude: 10, longitude: 20 }] },
    read: response => {
      const replies = [
        response,
        Response.json({ properties: { forecast: 'https://api.weather.gov/gridpoints/XX/1,2/forecast' } }),
        Response.json({ properties: { periods: [
          { isDaytime: true, name: 'Monday', startTime: '2026-01-05T09:00:00Z', temperature: 40, temperatureUnit: 'F' },
        ] } }),
      ];
      return getForecast({ city: 'Example', state: undefined }, { signal, fetchResponse: async () => replies.shift() });
    },
    check: result => assert.equal(result.days[0].high, 40),
  },
  {
    name: 'search',
    limit: 1_000_000,
    json: { type: 'search', web: { results: [] } },
    read: response => tokenSearch({
      query: 'example', count: 1, connectionRef: 'fixture', signal,
      capabilities: { http: { fetch: async () => response }, connections: { getAccessToken: async () => 'fixture' } },
    }),
    check: result => assert.deepEqual(result, []),
  },
  {
    name: 'audio metadata',
    limit: 8192,
    json: {
      id: '123', mime_type: 'audio/ogg', file_size: 1,
      url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/',
    },
    read: response => {
      const replies = [response, new Response(Uint8Array.of(1))];
      return fetchAudio({
        mediaId: '123', signal, config: { accessToken: 'fixture', phoneNumberId: '456' }, fetch: async () => replies.shift(),
      });
    },
    check: result => assert.deepEqual(result, { mime: 'audio/ogg', base64: 'AQ==' }),
    invalid: /Invalid voice note metadata/,
  },
];

for (const { name, limit, json, read, check, invalid = TypeError } of readers) {
  test(`${name} strips a leading BOM and refuses malformed UTF-8`, async () => {
    const bom = new Response('\uFEFF' + JSON.stringify(json));
    check(await read(bom));
    assert.equal(bom.body.locked, false);

    const prefix = JSON.stringify({ ...json, extra: '' }).slice(0, -2);
    const malformed = new Response(Buffer.concat([Buffer.from(prefix), Buffer.from([0xff]), Buffer.from('"}')]));
    await assert.rejects(read(malformed), invalid);
    assert.equal(malformed.body.locked, false);
  });

  test(`${name} enforces the streamed byte limit even if cancellation rejects`, async () => {
    let canceled = false;
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(limit + 1)); },
      cancel() {
        canceled = true;
        throw new Error('cancellation failed');
      },
    }));
    await assert.rejects(read(response), /too (?:much|large)|exceeds the byte limit|smaller calendar/);
    assert.equal(canceled, true);
    assert.equal(response.body.locked, false);
  });
}
