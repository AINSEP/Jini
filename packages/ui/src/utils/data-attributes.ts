/**
 * Host `data-*` attributes for a component's root element. The key type keeps `className`, `role`,
 * handlers and `aria-*` out; components also spread these first, so their own attributes win.
 */
export type DataAttributes = Readonly<Record<`data-${string}`, string | number | boolean | undefined>>;
