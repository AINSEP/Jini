import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { ObservabilityProvider, usePageTiming } from '../../../index.js';

describe('usePageTiming', () => {
  it('times each page once under StrictMode and abandons only the page that was left', async () => {
    const ended: string[] = [];
    const startView = vi.fn(({ name }: { name: string }) => {
      let open = true;
      const end = (outcome: string) => { if (open) ended.push(`${name} ${outcome}`); open = false; };
      return { ready: () => end('ready'), failed: () => end('failed'), abandon: () => end('abandoned') };
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <ObservabilityProvider observability={createNoopObservabilityPort({})} pageTimings={{ startView, dispose: () => {} }}>
          {children}
        </ObservabilityProvider>
      </StrictMode>
    );
    const { rerender } = renderHook(({ name, ready }) => usePageTiming({ name, ready }), { wrapper, initialProps: { name: '/a', ready: false } });
    rerender({ name: '/b', ready: false });
    await Promise.resolve();
    rerender({ name: '/b', ready: true });
    expect(startView.mock.calls.map(([input]) => input.name)).toEqual(['/a', '/b']);
    expect(ended).toEqual(['/a abandoned', '/b ready']);
  });

  it('starts a new view for a new navigatedAt on the same route, and reuses it under StrictMode', async () => {
    const ended: string[] = [];
    const startView = vi.fn(({ navigatedAt }: { name: string; navigatedAt?: number | undefined }) => {
      let open = true;
      const end = (outcome: string) => { if (open) ended.push(`${navigatedAt} ${outcome}`); open = false; };
      return { ready: () => end('ready'), failed: () => end('failed'), abandon: () => end('abandoned') };
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <ObservabilityProvider observability={createNoopObservabilityPort({})} pageTimings={{ startView, dispose: () => {} }}>
          {children}
        </ObservabilityProvider>
      </StrictMode>
    );
    const { rerender } = renderHook(
      ({ navigatedAt, ready }) => usePageTiming({ name: '/items/:id', ready, navigatedAt }),
      { wrapper, initialProps: { navigatedAt: 1, ready: false } },
    );
    rerender({ navigatedAt: 2, ready: true });
    await Promise.resolve();
    rerender({ navigatedAt: 3, ready: true });
    await Promise.resolve();
    expect(startView.mock.calls.map(([input]) => input.navigatedAt)).toEqual([1, 2, 3]);
    expect(ended).toEqual(['2 ready', '1 abandoned', '3 ready']);
  });
});
