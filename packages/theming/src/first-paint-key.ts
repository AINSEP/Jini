/** Where the runtime saves the painted look and the first-paint script reads it. */
export const firstPaintKey = (cacheKey: string): string => `${cacheKey}:first-paint`;
