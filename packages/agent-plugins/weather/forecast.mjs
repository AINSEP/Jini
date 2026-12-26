const geocodingUrl = 'https://geocoding-api.open-meteo.com/v1/search';
const forecastOrigin = 'https://api.weather.gov';

async function readJson(fetchResponse, url, signal) {
  const timeout = AbortSignal.timeout(8000);
  const response = await fetchResponse(url, {
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { 'User-Agent': 'AgentPlugin-Weather/1.0', Accept: 'application/geo+json, application/json' },
  });
  // Error pages and empty responses cannot contain forecast data.
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Forecast provider returned HTTP ${response.status}.`);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      // Bound memory even when an upstream server omits Content-Length.
      if (length > 1_000_000) throw new Error('Forecast provider response is too large.');
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    // Cleanup must preserve the read outcome even if the provider fails to cancel.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function selectPlace(places, state) {
  const stateName = state?.trim().toLowerCase();
  return places.find(place => Number.isFinite(place.latitude) && Number.isFinite(place.longitude)
    && (!stateName || place.admin1?.toLowerCase() === stateName));
}

function forecastUrl(value) {
  const url = new URL(value);
  // Only follow daily grid forecasts on the original service.
  if (url.origin !== forecastOrigin || url.username || url.password || url.search || url.hash
      || !/^\/gridpoints\/[A-Z]+\/\d+,\d+\/forecast$/u.test(url.pathname)) {
    throw new Error('Forecast provider returned an unexpected grid URL.');
  }
  return url;
}

function temperature(period, units) {
  const { temperature: value, temperatureUnit } = period;
  // Unknown upstream units must never be interpreted as Fahrenheit or Celsius.
  if (!Number.isFinite(value) || !['C', 'F'].includes(temperatureUnit)) {
    throw new Error('Forecast provider returned an invalid temperature.');
  }
  if (temperatureUnit === units) return Math.round(value);
  return Math.round(units === 'C' ? (value - 32) / 1.8 : value * 1.8 + 32);
}

function dailyForecast(periods, units, days) {
  return periods.flatMap((day, index) => {
    if (day.isDaytime !== true) return [];
    // A truncated response may stop before the corresponding night.
    const following = periods[index + 1];
    const night = following?.isDaytime === false ? following : undefined;
    const precipitation = [day, night].map(period => period?.probabilityOfPrecipitation?.value).filter(Number.isFinite);
    return [{
      name: day.name, date: day.startTime.slice(0, 10), high: temperature(day, units),
      low: night ? temperature(night, units) : null,
      conditions: day.shortForecast, rain: precipitation.length ? Math.max(...precipitation) : null,
    }];
  }).slice(0, days);
}

export async function getForecast({ city, state, units = 'F', days = 5 }, { fetchResponse = fetch, signal } = {}) {
  const name = city.trim();
  // The geocoder does not reliably resolve this common city abbreviation.
  const query = /^la$/iu.test(name) ? 'Los Angeles' : name;
  const geocoder = new URL(geocodingUrl);
  geocoder.search = new URLSearchParams({ name: query, count: '20', countryCode: 'US', language: 'en' }).toString();
  const locations = await readJson(fetchResponse, geocoder, signal);
  const place = selectPlace(locations.results ?? [], state);
  if (!place) throw new Error('No matching US city was found.');
  const coordinates = [place.latitude, place.longitude].map(value => value.toFixed(4)).join(',');
  const { properties } = await readJson(fetchResponse, new URL(`/points/${coordinates}`, forecastOrigin), signal);
  const source = forecastUrl(properties.forecast);
  const { properties: forecast } = await readJson(fetchResponse, source, signal);
  const dates = dailyForecast(forecast.periods, units, days);
  if (dates.length === 0) throw new Error('The forecast provider returned no daily data.');
  return {
    city: place.name, state: place.admin1, timeZone: properties.timeZone,
    updated: forecast.updated, source: source.href, units, days: dates,
  };
}
