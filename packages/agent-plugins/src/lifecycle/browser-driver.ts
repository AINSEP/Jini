/** An advisory capability declared in the portable plugin manifest extension's provides list. */
export const BROWSER_DRIVER_CAPABILITY = 'browser-driver';

/** Discover drivers by declared capability. The host still decides which plugins it may load. */
export function providesBrowserDriver({ plugin }: { plugin: { readonly provides?: readonly string[] | undefined } }): boolean {
  return plugin.provides?.includes(BROWSER_DRIVER_CAPABILITY) ?? false;
}
