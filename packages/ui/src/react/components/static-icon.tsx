import type { ReactNode } from 'react';
import type { IconRenderer } from './icon-renderer-types.js';

/** Share only the plain SVG shell; each catalog keeps its JSX artwork and special variants. */
export function staticIcon({ children }: { children: ReactNode }): IconRenderer {
  return (common) => <svg {...common}>{children}</svg>;
}
