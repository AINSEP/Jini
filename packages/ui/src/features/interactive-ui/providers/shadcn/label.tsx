/**
 * Styles ported from shadcn's `new-york` style registry (`ui.shadcn.com/r/styles/new-york/label.json`,
 * 2026-08-18). The fixed class list needs no variant selector. Pulled in because
 * `checkbox`/`radio-group`/`select` wrappers pair a visible label with their control.
 */
import * as React from 'react';
import * as LabelPrimitive from '@radix-ui/react-label';

import { cn } from './lib/utils.js';

const Label = React.forwardRef<
  React.ElementRef<typeof LabelPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof LabelPrimitive.Root>
>(({ className, ...props }, ref) => <LabelPrimitive.Root ref={ref} className={cn({ inputs: ['text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70', className] })} {...props} />);
Label.displayName = LabelPrimitive.Root.displayName;

export { Label };
