/**
 * Ported from `npx shadcn@latest add table` (real CLI run, 2026-08-08, against a
 * scratch Vite+Tailwind v4 project — see packages/ui/src/features/interactive-ui/README.md). Only the `cn` import path changed
 * (`@/lib/utils` -> `./lib/utils.js`, this monorepo's relative-import convention); every
 * retained class name, `data-slot` attribute, and prop shape below is unmodified CLI output.
 * The footer is the CLI's own `TableFooter` (used by the totals row); the unused caption primitive is omitted.
 */
import * as React from 'react';

import { cn } from './lib/utils.js';

function Table({ className, ...props }: React.ComponentProps<'table'>) {
  return (
    <div data-slot="table-container" className="relative w-full overflow-x-auto">
      <table data-slot="table" className={cn({ inputs: ['w-full caption-bottom text-sm', className] })} {...props} />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return <thead data-slot="table-header" className={cn({ inputs: ['[&_tr]:border-b', className] })} {...props} />;
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return <tbody data-slot="table-body" className={cn({ inputs: ['[&_tr:last-child]:border-0', className] })} {...props} />;
}

function TableFooter({ className, ...props }: React.ComponentProps<'tfoot'>) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn({ inputs: ['bg-muted/50 border-t font-medium [&>tr]:last:border-b-0', className] })}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return (
    <tr
      data-slot="table-row"
      className={cn({ inputs: [
        'border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted',
        className,
      ] })}
      {...props}
    />
  );
}

function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn({ inputs: [
        'h-10 px-2 text-left align-middle font-medium whitespace-nowrap text-foreground [&:has([role=checkbox])]:pr-0',
        className,
      ] })}
      {...props}
    />
  );
}

function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return (
    <td
      data-slot="table-cell"
      className={cn({ inputs: ['p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0', className] })}
      {...props}
    />
  );
}

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell };
