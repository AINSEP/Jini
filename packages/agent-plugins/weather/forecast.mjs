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

const globalForecastUrl = 'https://api.open-meteo.com/v1/forecast';
const weatherConditions = {
  0: 'Clear', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
  56: 'Light freezing drizzle', 57: 'Heavy freezing drizzle', 61: 'Light rain', 63: 'Rain',
  65: 'Heavy rain', 66: 'Light freezing rain', 67: 'Heavy freezing rain', 71: 'Light snow',
  73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Light showers', 81: 'Showers',
  82: 'Heavy showers', 85: 'Snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorms',
  96: 'Thunderstorms with hail', 99: 'Thunderstorms with heavy hail',
};
const weekday = new Intl.DateTimeFormat('en', { weekday: 'long', timeZone: 'UTC' });

function globalDay(daily, date, index) {
  const high = daily.temperature_2m_max?.[index];
  const low = daily.temperature_2m_min?.[index];
  const rain = daily.precipitation_probability_max?.[index];
  if (!Number.isFinite(high)) throw new Error('Forecast provider returned an invalid temperature.');
  return {
    name: weekday.format(new Date(date)), date, high: Math.round(high),
    low: Number.isFinite(low) ? Math.round(low) : null,
    conditions: weatherConditions[daily.weather_code?.[index]] ?? 'Unknown',
    rain: Number.isFinite(rain) ? rain : null,
  };
}

async function globalForecast({ place, units, days, fetchResponse, signal }) {
  const source = new URL(globalForecastUrl);
  source.search = new URLSearchParams({
    latitude: String(place.latitude), longitude: String(place.longitude),
    timezone: 'auto', forecast_days: String(days), temperature_unit: units === 'C' ? 'celsius' : 'fahrenheit',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
  }).toString();
  const { daily, timezone } = await readJson(fetchResponse, source, signal);
  if (!daily?.time?.length) throw new Error('The forecast provider returned no daily data.');
  return {
    city: place.name, state: place.admin1, timeZone: timezone,
    updated: null, source: source.href, units,
    days: daily.time.slice(0, days).map((date, index) => globalDay(daily, date, index)),
  };
}

async function usForecast({ place, units, days, fetchResponse, signal }) {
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

async function geocode({ city, state, country, fetchResponse, signal }) {
  const name = city.trim();
  // The geocoder does not reliably resolve this common city abbreviation.
  const query = country === 'US' && /^la$/iu.test(name) ? 'Los Angeles' : name;
  const geocoder = new URL(geocodingUrl);
  geocoder.search = new URLSearchParams({ name: query, count: '20', countryCode: country, language: 'en' }).toString();
  const locations = await readJson(fetchResponse, geocoder, signal);
  const place = selectPlace(locations.results ?? [], state);
  if (!place) throw new Error(`No matching ${country} city was found.`);
  return place;
}

/**
 * @param {{ city: string, state?: string, countryCode?: string, units?: string, days?: number }} input
 * @param {{ fetchResponse?: (url: URL, options: RequestInit) => Promise<Response>, signal?: AbortSignal }} [options]
 */
export async function getForecast({ city, state, countryCode = 'US', units = 'F', days = 5 }, { fetchResponse = fetch, signal } = {}) {
  const country = countryCode.toUpperCase();
  const place = await geocode({ city, state, country, fetchResponse, signal });
  const forecast = country === 'US' ? usForecast : globalForecast;
  return forecast({ place, units, days, fetchResponse, signal });
}
