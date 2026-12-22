import { createElement, lazy, useState, type ComponentType, type LazyExoticComponent, type ReactElement } from 'react';
import { createRecoverableLazy } from '@jini-ai/core/recoverable-lazy';

const bound = createRecoverableLazy({
  react: { createElement, lazy, useState },
  browser: () => ({
    window: typeof window === 'undefined' ? undefined : window,
    document: typeof document === 'undefined' ? undefined : document,
  }),
});

/** A view whose failed import can be retried, built without reaching into another package's React kit. */
export function recoverableLazy<P extends object>({ load, title }: { load: () => Promise<{ default: ComponentType<P> }>; title: string }) {
  return bound(load, title) as LazyExoticComponent<(props: P) => ReactElement>;
}
