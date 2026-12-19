import { getForecast } from './forecast.mjs';

export default {
  invoke({ input, capabilities, signal }) {
    const fetchResponse = (url, options) => capabilities.http.fetch({ url: url.href }, options);
    return getForecast(input, { fetchResponse, signal });
  },
};
