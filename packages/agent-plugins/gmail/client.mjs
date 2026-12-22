const api = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const failures = new Map([
  [401, 'Mailbox sign-in expired. Reconnect the account.'],
  [403, 'Mailbox access was denied. Check the account, scopes, and organization policy.'],
  [404, 'The message, thread, or draft was not found.'],
]);

export class MailError extends Error {}

function appendQuery(url, query) {
  for (const [key, value] of Object.entries(query)) {
    // The provider accepts repeated keys for labels and metadata headers.
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) url.searchParams.append(key, item);
    }
  }
}

async function readAnswer(response) {
  // Error bodies can include message contents and must stay out of tool results.
  if (!response.ok) {
    await response.body?.cancel();
    throw new MailError(failures.get(response.status) ?? 'Mailbox API returned HTTP ' + response.status + '.');
  }
  // Deleting answers with no content.
  return response.status === 204 ? {} : response.json();
}

export function createMailboxClient({ accessToken, fetch, signal }) {
  return async ({ path, query = {}, method = 'GET', body }) => {
    // No credential is available when the host has not issued a scoped grant.
    if (!accessToken) throw new MailError('Connect the mailbox before using this tool.');
    const url = new URL(path, api);
    appendQuery(url, query);
    const timeout = AbortSignal.timeout(8_000);
    const response = await fetch(url, {
      method,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: 'Bearer ' + accessToken, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return readAnswer(response);
  };
}
