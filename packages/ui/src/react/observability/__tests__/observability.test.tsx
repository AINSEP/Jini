import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { ObservabilityProvider, TracedErrorBoundary, UiFailureProvider, useObservability, useRouteChangeTiming } from '../../../index.js';

function recordingPort(_required: Record<string, never>) {
  const ended: unknown[] = [];
  const trackOperation: ObservabilityPort['trackOperation'] = ({ name, attributes }) => ({
    run: work => work(),
    end: outcome => { ended.push({ name, attributes, outcome }); },
  });
  return {
    ended,
    port: { ...createNoopObservabilityPort({}), trackOperation },
  };
}

describe('ui observability', () => {
  it('keeps the first port it is given', () => {
    const { port: first } = recordingPort({});
    const { port: second } = recordingPort({});
    const seen: unknown[] = [];
    function Probe(_required: Record<string, never>): ReactNode { seen.push(useObservability({})); return null; }
    const { rerender } = render(<ObservabilityProvider observability={first}><Probe /></ObservabilityProvider>);
    expect(seen).toContain(first);
    seen.length = 0;
    rerender(<ObservabilityProvider observability={second}><Probe /></ObservabilityProvider>);
    expect(new Set(seen)).toEqual(new Set([first]));
  });

  it('provides the shared no-op port outside a provider', () => {
    const { result } = renderHook(() => useObservability({}));
    expect(result.current).toBe(createNoopObservabilityPort({}));
  });

  it('records one span per committed route change', () => {
    const { port, ended } = recordingPort({});
    const { rerender } = renderHook(
      ({ route, at }: { route: string; at: number }) => useRouteChangeTiming({ observability: port, route, now: () => at }),
      { initialProps: { route: '/a', at: 10 } },
    );
    rerender({ route: '/b', at: 35 });
    rerender({ route: '/b', at: 50 });
    rerender({ route: '/c', at: 55 });
    expect(ended).toEqual([
      { name: 'ui.route', attributes: { 'route.from': '/a', 'route.to': '/b' }, outcome: { outcome: 'navigated', failed: false, attributes: { 'route.duration_ms': 25 } } },
      { name: 'ui.route', attributes: { 'route.from': '/b', 'route.to': '/c' }, outcome: { outcome: 'navigated', failed: false, attributes: { 'route.duration_ms': 20 } } },
    ]);
  });

  it('uses the browser clock by default and a supplied operation name', () => {
    const { port, ended } = recordingPort({});
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10);
    try {
      const { rerender } = renderHook(
        ({ route }: { route: string }) => useRouteChangeTiming({ observability: port, route, name: 'ui.panel' }),
        { initialProps: { route: '/a' } },
      );
      clock.mockReturnValue(25);
      rerender({ route: '/b' });
      expect(ended).toEqual([{ name: 'ui.panel', attributes: { 'route.from': '/a', 'route.to': '/b' },
        outcome: { outcome: 'navigated', failed: false, attributes: { 'route.duration_ms': 15 } } }]);
    } finally {
      clock.mockRestore();
    }
  });

  it('records a failed operation when a pane throws', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { port, ended } = recordingPort({});
    function Boom(_required: Record<string, never>): ReactNode { throw new Error('boom'); }
    try {
      render(
        <ObservabilityProvider observability={port}>
          <TracedErrorBoundary title="Pane failed" incident={{ step: 'Open pane', operation: 'ui.pane' }}><Boom /></TracedErrorBoundary>
        </ObservabilityProvider>,
      );
      expect(screen.getByRole('alert').textContent).toContain('Pane failed');
      expect(ended).toEqual([{ name: 'ui.pane', attributes: { 'error.step': 'Open pane' }, outcome: { outcome: 'failed', failed: true, attributes: { 'error.type': 'Error' } } }]);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('records the type of a non-Error throw and forwards the retry controls', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { port, ended } = recordingPort({});
    let failed = true;
    const onRetry = vi.fn(() => { failed = false; });
    function Pane(_required: Record<string, never>): ReactNode {
      if (failed) throw 'pane failure';
      return <p>Pane ready</p>;
    }
    try {
      render(
        <ObservabilityProvider observability={port}>
          <TracedErrorBoundary title="Pane failed" incident={{ step: 'Open pane', operation: 'ui.pane' }} retryLabel="Reload pane" onRetry={onRetry}>
            <Pane />
          </TracedErrorBoundary>
        </ObservabilityProvider>,
      );
      expect(ended).toEqual([{ name: 'ui.pane', attributes: { 'error.step': 'Open pane' }, outcome: { outcome: 'failed', failed: true, attributes: { 'error.type': 'string' } } }]);
      fireEvent.click(screen.getByRole('button', { name: 'Reload pane' }));
      expect(onRetry).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Pane ready')).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });
});

const paneIncident = { step: 'Open pane', operation: 'ui.pane' };
const paneReference = 'ERR-0000-0000-0000-0041';
const paneError = Object.assign(new Error('Pane data could not be rendered'), { code: 'PANE_RENDER_FAILED' as const });

function RoutePane({ failed }: { failed: boolean }): ReactNode {
  // Simulate a render failure until the host makes the route available again.
  if (failed) throw paneError;
  return <p>Pane ready</p>;
}

it('gives host recovery UI the recorded reference and a reset that retries the route', () => {
  const record = vi.fn(() => ({ errorId: paneReference }));
  const reporter = { record };
  let failed = true;
  const onRetry = vi.fn(() => { failed = false; });
  function Pane() { return <RoutePane failed={failed} />; }
  render(
    <UiFailureProvider reporter={reporter}>
      <TracedErrorBoundary title="Default recovery" incident={paneIncident} onRetry={onRetry}
        fallback={(ref, reset) => <button onClick={reset}>Retry {ref}</button>}>
        <Pane />
      </TracedErrorBoundary>
    </UiFailureProvider>,
    { onCaughtError: () => {} },
  );
  expect(record).toHaveBeenCalledExactlyOnceWith({ ...paneIncident, error: paneError });
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: `Retry ${paneReference}` }));
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Pane ready')).toBeInTheDocument();
});

it('keeps a hidden failure recorded and supports retries and navigation through the reset key', () => {
  const { port, ended } = recordingPort({});
  const record = vi.fn(() => ({ errorId: paneReference }));
  const reporter = { record };
  const fallback = vi.fn(() => <p>Host fallback</p>);
  const route = (resetKey: string, failed: boolean) => (
    <ObservabilityProvider observability={port}>
      <UiFailureProvider reporter={reporter}>
        <TracedErrorBoundary title="Default recovery" incident={paneIncident} hidden fallback={fallback} resetKey={resetKey}>
          <RoutePane failed={failed} />
        </TracedErrorBoundary>
      </UiFailureProvider>
    </ObservabilityProvider>
  );
  const { container, rerender } = render(route('/pane:1', true), { onCaughtError: () => {} });
  expect(container).toBeEmptyDOMElement();
  expect(fallback).not.toHaveBeenCalled();
  expect(record).toHaveBeenCalledExactlyOnceWith({ ...paneIncident, error: paneError });
  expect(ended).toHaveLength(1);
  rerender(route('/pane:1', false));
  expect(container).toBeEmptyDOMElement();
  rerender(route('/pane:2', false));
  expect(screen.getByText('Pane ready')).toBeInTheDocument();
  rerender(route('/other:1', true));
  expect(container).toBeEmptyDOMElement();
  rerender(route('/pane:1', false));
  expect(screen.getByText('Pane ready')).toBeInTheDocument();
  expect(record).toHaveBeenCalledTimes(2);
});
