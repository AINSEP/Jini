/**
 * Catalog of placeholder endpoints shown as input hints. These are never called: they use the
 * reserved `example.com` domain (RFC 2606). They live in one owned catalog so a component default
 * label and the settings dictionaries that key translations by that label share one string.
 */
export const PLACEHOLDER_ENDPOINTS = {
  /** Hint for an optional provider base-URL override. */
  apiBaseUrl: 'https://api.example.com',
} as const;
