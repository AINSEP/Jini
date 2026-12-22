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
});
