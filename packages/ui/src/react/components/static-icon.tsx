import type { ReactNode } from 'react';
import type { CommonIconProps, IconRenderer } from './icon-renderer-types.js';

/** Share the SVG shell; fixed fill/stroke overrides follow caller props, just as in the artwork. */
export function staticIcon(
  { children }: { children: ReactNode },
  overrides: Pick<CommonIconProps, 'fill' | 'stroke'> = {},
): IconRenderer {
  return (common) => <svg {...common} {...overrides}>{children}</svg>;
}
