/** What a provider sends when the account has no credit. Google's "exceeded your current quota" also means a rate limit. */
const noCredit = /"(?:code|type)"\s*:\s*"(?:insufficient_quota|billing_not_active|credit_balance_exhausted)"|credit balance is too low|no credits remaining/iu;
/** Timeouts, conflicts and rate limits can pass on a retry. Every other 4xx answers the same request the same way. */
const retryable = new Set([408, 409, 425, 429]);

function providerMessage(body: string, status: number): string {
  try {
    const { error } = JSON.parse(body) as { error?: { message?: unknown } | string };
    const message = typeof error === 'object' ? error.message : error;
    if (typeof message === 'string' && message) return message;
  } catch { /* Not JSON: the body itself is the message. */ }
  return body.trim().slice(0, 1_000) || `The provider answered with status ${status}.`;
}

/** The provider's own message when a retry cannot fix its error, else undefined. Leaves the response readable. */
export async function finalError(response: Response): Promise<string | undefined> {
  const { status } = response;
  if (status < 400) return undefined;
  const body = await response.clone().text();
  const final = (status < 500 && !retryable.has(status)) || noCredit.test(body);
  return final ? providerMessage(body, status) : undefined;
}
