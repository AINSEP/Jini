/**
 * @file Whether this realm supports `@scope`, so a host knows when to request the
 * selector-prefix fallback from `scopePluginCss`/`readAgentPluginAsset`.
 * @complexity O(1).
 */
export function hasCssScopeSupport(
  required: { view?: Window | undefined } = {},
  _optional: Record<string, never> = {},
): boolean {
  const { view } = required;
  return typeof (view as (Window & { CSSScopeRule?: unknown }) | undefined)?.CSSScopeRule !== 'undefined';
}
