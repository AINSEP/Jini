import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getForecast } from '../forecast.mjs';

const source = 'https://api.weather.gov/gridpoints/LOX/1,2/forecast';
const locations = { results: [
  { name: 'Los Angeles', admin1: 'Texas', latitude: 28, longitude: -99 },
  { name: 'Los Angeles', admin1: 'California', latitude: 34.05223, longitude: -118.24368 },
] };
const points = { properties: { forecast: source, timeZone: 'America/Los_Angeles' } };
const forecasts = { properties: { updated: '2026-10-01', periods: [
  { isDaytime: false, temperature: 50, temperatureUnit: 'F' },
  { isDaytime: true, name: 'Thursday', startTime: '2026-10-01T08:00:00-07:00', temperature: 68, temperatureUnit: 'F',
    shortForecast: 'Sunny', probabilityOfPrecipitation: { value: 0 } },
  { isDaytime: false, temperature: 50, temperatureUnit: 'F', probabilityOfPrecipitation: { value: 25 } },
  { isDaytime: true, name: 'Friday', startTime: '2026-10-02T08:00:00-07:00', temperature: 69, temperatureUnit: 'F',
    shortForecast: 'Cloudy' },
] } };

function httpFixture(...replies) {
  const urls = [];
  return {
    urls,
    fetchResponse: async (url, options) => {
      assert.equal(options.redirect, 'error');
      urls.push(url);
      assert.ok(replies.length > 0, 'unexpected HTTP request');
      return Response.json(replies.shift());
    },
  };
}

test('selects the requested state, converts units, and pairs days with their nights', async () => {
  const http = httpFixture(locations, points, forecasts);
  const result = await getForecast({ city: ' LA ', state: 'california', units: 'C', days: 1 }, http);
  assert.deepEqual(result, {
    city: 'Los Angeles', state: 'California', timeZone: 'America/Los_Angeles', updated: '2026-10-01',
    source, units: 'C', days: [{ name: 'Thursday', date: '2026-10-01', high: 20, low: 10, rain: 25, conditions: 'Sunny' }],
  });
  assert.equal(http.urls[0].searchParams.get('name'), 'Los Angeles');
  assert.equal(http.urls[0].searchParams.get('countryCode'), 'US');
  assert.equal(http.urls[1].href, 'https://api.weather.gov/points/34.0522,-118.2437');
  assert.equal(http.urls[2].href, source);
});

test('keeps the final daytime forecast when the response has no corresponding night', async () => {
  const http = httpFixture(locations, points, forecasts);
  const result = await getForecast({ city: 'Los Angeles', state: 'California' }, http);
  assert.deepEqual(result.days[1], {
    name: 'Friday', date: '2026-10-02', high: 69, low: null, conditions: 'Cloudy', rain: null,
  });
});

test('rejects an upstream grid URL on a different origin before fetching it', async () => {
  const http = httpFixture(locations, { properties: { forecast: 'https://example.test/gridpoints/LOX/1,2/forecast' } });
  await assert.rejects(getForecast({ city: 'Los Angeles' }, http), /unexpected grid URL/);
  assert.equal(http.urls.length, 2);
});

test('fails when no matching US city is available', async () => {
  const http = httpFixture(locations);
  await assert.rejects(getForecast({ city: 'Los Angeles', state: 'Maine' }, http), /No matching US city/);
  assert.equal(http.urls.length, 1);
});
