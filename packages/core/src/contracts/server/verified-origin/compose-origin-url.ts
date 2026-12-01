import type { VerifiedOrigin } from "./types.js";

/** Keep the verified base path and elide only the scheme's standard port. */
export function composeOriginUrl({ origin }: { origin: VerifiedOrigin }): string {
  const matchesDefaultPort = (origin.scheme === "https" && origin.port === 443) || (origin.scheme === "http" && origin.port === 80);
  const isDefaultPort = origin.port === undefined || matchesDefaultPort;
  const authority = isDefaultPort ? origin.host : `${origin.host}:${origin.port}`;
  return `${origin.scheme}://${authority}${origin.basePath ?? ""}`;
}
