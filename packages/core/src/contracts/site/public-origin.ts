export function resolvePublicOrigin({ configured: raw, derivedPublicOrigin, invalidConfiguredOrigin }: {
  configured: string | undefined;
  derivedPublicOrigin: string | undefined;
  invalidConfiguredOrigin(input: { configured: string; reason: 'url' | 'protocol' }): undefined;
}, _optional = {}): string | undefined {
  const configured = raw?.trim();
  const fallback = derivedPublicOrigin || undefined;
  if (!configured) return fallback;
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    return invalidConfiguredOrigin({ configured, reason: 'url' }) ?? fallback;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return invalidConfiguredOrigin({ configured, reason: 'protocol' }) ?? fallback;
  }
  return url.origin;
}
