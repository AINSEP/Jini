import { createElement, lazy, useState, type ComponentType, type LazyExoticComponent, type ReactElement } from 'react';
import { createRecoverableLazy } from '@jini-ai/core/recoverable-lazy';

const bound = createRecoverableLazy({
  react: { createElement, lazy, useState },
  browser: () => ({
    window: typeof window === 'undefined' ? undefined : window,
    document: typeof document === 'undefined' ? undefined : document,
  }),
});

/** Share a lazy loader across mounts. A retry replaces the rejected lazy payload. */
export function recoverableLazy<P extends object>(load: () => Promise<{ default: ComponentType<P> }>, title: string) {
  return bound(load, title) as LazyExoticComponent<(props: P) => ReactElement>;
}
