/** @file Where a page's outbound call went, as a server may store it. The general rules mask every
 * numbered address, which leaves a URL that no longer parses and a call to an unknown host. This
 * computer's own address points at nobody, so it is read from the parsed URL and kept. */
import { isLoopbackLiteral } from './loopback-address.js';
import { redactSecrets } from './redact.js';

const isOwnHost = (hostname: string): boolean => {
  const bare = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return bare === 'localhost' || isLoopbackLiteral({ address: bare });
};

function parsed(url: string): URL | undefined {
  return URL.canParse(url) ? new URL(url) : undefined;
}

/** Scheme, host and port only: user info, path, query and fragment are dropped. A loopback host is
 * kept and every other address is masked. Text that is not a URL is masked like any other text.
 * @example redactOutboundUrl({ url: 'http://me:pw@127.0.0.1:4310/a?b=c' }) // 'http://127.0.0.1:4310' */
export function redactOutboundUrl({ url }: { url: string }, _optional: Record<string, never> = {}): string {
  const target = parsed(url);
  if (target === undefined) return redactSecrets({ input: url });
  const address = `${target.protocol}//${target.host}`;
  return isOwnHost(target.hostname) ? address : redactSecrets({ input: address });
}

/** A failure written `<host>: <reason>`, masked, except for a loopback host in front of the reason.
 * @example redactOutboundError({ error: '127.0.0.1: TypeError' }) // '127.0.0.1: TypeError' */
export function redactOutboundError({ error }: { error: string }, _optional: Record<string, never> = {}): string {
  const at = error.indexOf(': ');
  if (at < 0 || !isOwnHost(error.slice(0, at))) return redactSecrets({ input: error });
  return error.slice(0, at) + redactSecrets({ input: error.slice(at) });
}
