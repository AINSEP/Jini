import type { TraceTimelineSelector } from './reader.js';

// Require exactly one nonempty selector before the CLI opens the trace file.
export function singleTraceSelector(selectors: readonly TraceTimelineSelector[]): TraceTimelineSelector | undefined {
  const [selector] = selectors;
  if (!selector || selectors.length !== 1 || Object.values(selector).includes('')) return undefined;
  return selector;
}
