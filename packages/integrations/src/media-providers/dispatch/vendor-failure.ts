import { fromHttpResponse, fromThrown, type FailureRecord } from '@jini-ai/core/redaction';

/** Keep existing short adapter messages while exposing the longer scrubbed evidence. */
function tagged(message: string, failure: FailureRecord, limit: number) {
  const text = failure.vendorMessage ?? '';
  const excerpt = text.length > limit ? text.slice(0, limit - 1) + '…' : text;
  return Object.assign(new Error(excerpt ? `${message}: ${excerpt}` : message), { code: failure.code, failure });
}

/** Request header values, whole and without their auth scheme: providers can echo either. */
function headerSecrets(headers: RequestInit['headers']): string[] {
  const values = [...new Headers(headers).values()];
  return values.flatMap(value => [value, value.replace(/^(Bearer|Basic) /i, '')]);
}

export async function vendorHttpError(response: Response, tag: string, headers?: RequestInit['headers']) {
  const failure = await fromHttpResponse({ response }, { exactSecrets: headerSecrets(headers) });
  return tagged(`${tag} ${response.status}`, failure, 240);
}

export function vendorBodyError(tag: string, message: string, code = 'INVALID_VENDOR_RESPONSE', headers?: RequestInit['headers']) {
  return tagged(tag, fromThrown({ error: { code, message } }, { exactSecrets: headerSecrets(headers) }), 200);
}
