const base = 'https://api.notion.com/v1';

export async function request({ capabilities, connectionRef, path, payload, signal }) {
  const token = await capabilities.connections.getAccessToken({ connectionRef });
  if (!token) throw new Error('This workspace connection has no access token.');
  const response = await capabilities.http.fetch({ url: base + path }, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Notion-Version': '2025-09-03',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal,
  });
  // Upstream errors can echo request data. Report only the status.
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`The workspace service returned HTTP ${response.status}.`);
  }
  return response.json();
}

export function pageSummary({ id, url }) {
  return { id, url };
}
