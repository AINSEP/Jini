const origin = 'https://boards-api.greenhouse.io';
const boardPath = /^\/v1\/boards\/[a-z0-9_-]{1,80}\/jobs$/u;

function feedUrl(value) {
  const url = URL.parse(value);
  if (!url || url.origin !== origin || !boardPath.test(url.pathname)
      || url.username || url.password || url.search || url.hash) {
    throw new Error('Use a public job board API URL.');
  }
  return url;
}

function validPostingUrl(url) {
  return typeof url === 'string' && url.length <= 600 && URL.parse(url)?.protocol === 'https:';
}

function jobRow({ id, title, updated_at: updated, absolute_url: source, location }) {
  // A feed row without a stable ID, date or public posting link cannot be used for tracking.
  if (!Number.isSafeInteger(id) || id <= 0 || typeof title !== 'string'
      || typeof updated !== 'string' || !validPostingUrl(source)) {
    throw new Error('The job board returned an invalid posting.');
  }
  const place = location?.name?.slice(0, 100) ?? 'location unspecified';
  return { key: String(id), updated, text: `${title.slice(0, 200)} (${place}) — ${source}` };
}

function extract(data, limit) {
  if (!Array.isArray(data.jobs)) throw new Error('The board returned an invalid jobs list.');
  return data.jobs.map(jobRow).sort((a, b) => b.updated.localeCompare(a.updated))
    .slice(0, limit).map(({ key, text }) => ({ key, text }));
}

async function read(response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('The public job board could not be read.');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) throw new Error('The job board feed is too large.');
      chunks.push(value);
    }
  } finally {
    // Cleanup must preserve the read outcome even if the provider fails to cancel.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

export const parseFeed = {
  invoke({ input: { url, text } }) {
    feedUrl(url);
    return { items: extract(JSON.parse(text), 2000) };
  },
};

export default {
  async invoke({ input: { board }, capabilities, signal }) {
    const url = feedUrl(`${origin}/v1/boards/${board}/jobs`).href;
    const timeout = AbortSignal.timeout(8000);
    const response = await capabilities.http.fetch({ url }, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    return { url, items: extract(await read(response), 10) };
  },
};
