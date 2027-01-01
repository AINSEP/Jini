// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Component, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import type { ActionFailureReporter } from '@jini-ai/core/errors/reporter';
import { KitErrorBoundary } from '../../react/components/KitErrorBoundary.js';
import { installWhiteScreenDetector } from '../../features/observability/white-screen.js';
import { mountRecoveringRenderer } from '../index.js';

const renderIncident = { step: 'Open application', operation: 'application.render' };
const bootIncident = { step: 'Mount application', operation: 'application.boot' };

let root: Root | undefined;
let stopMountDetector: (() => void) | undefined;
afterEach(() => {
  stopMountDetector?.();
  stopMountDetector = undefined;
  act(() => root?.unmount());
  root = undefined;
  cleanup();
  document.body.replaceChildren();
  document.documentElement.removeAttribute('data-app-mounted');
});

it.each([true, false])('recovers from a root provider fault (before first commit: %s) with one incident', async (initiallyBroken) => {
  document.body.innerHTML = '<div id="root"></div>';
  const { reporter, entries, reports } = createRecordingReporter({
    ids: ['ERR-0000-0000-0000-0042'], iso: '2026-01-01T00:00:00Z',
  });
  let broken = initiallyBroken;
  let crash: (() => void) | undefined;
  function Provider() {
    if (broken) throw new Error('private-root-canary');
    return <p>Application ready</p>;
  }
  function App() {
    const [, refresh] = useState(0);
    crash = () => { broken = true; refresh(n => n + 1); };
    return <Provider />;
  }
  await act(async () => {
    ({ stopMountDetector } = mountRecoveringRenderer({
      document, createRoot: (node, options) => (root = createRoot(node, options)), app: <App />,
      title: 'The application could not open.', reporter, renderIncident, bootIncident,
    }));
  });
  expect(document.documentElement.getAttribute('data-app-mounted')).toBe(initiallyBroken ? null : '1');
  if (!initiallyBroken) await act(async () => crash!());
  const alert = screen.getByRole('alert');
  expect(within(alert).getByText('The application could not open.', { selector: 'p' })).toBeVisible();
  expect(alert).toHaveTextContent('ERR-0000-0000-0000-0042');
  expect(alert).not.toHaveTextContent('private-root-canary');
  expect(reports.map(report => report.context.incidentId)).toEqual(['ERR-0000-0000-0000-0042']);
  expect(entries).toHaveLength(1);
  broken = false;
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(screen.getByText('Application ready')).toBeVisible();
  expect(document.documentElement).toHaveAttribute('data-app-mounted', '1');
});

it('reports the boot incident if the library mount never commits', () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="custom-root"></div>';
  const record = vi.fn(() => ({ errorId: 'ERR-0000-0000-0000-0044' }));
  const render = vi.fn();
  const createRoot = vi.fn(() => ({ render }));
  const mounted = mountRecoveringRenderer({
    document, createRoot, app: <p>Application ready</p>,
    title: 'The application could not open.', reporter: { record }, renderIncident, bootIncident,
  }, { rootId: 'custom-root' });
  try {
    expect(createRoot).toHaveBeenCalledExactlyOnceWith(document.getElementById('custom-root'), expect.anything());
    expect(render).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(5000);
    expect(record).toHaveBeenCalledExactlyOnceWith({ ...bootIncident, error: expect.any(Error) });
    expect(document.documentElement).not.toHaveAttribute('data-app-mounted');
  } finally {
    mounted.stopMountDetector();
    vi.useRealTimers();
  }
});

it.each([true, false])('uses one incident for an extension render failure (extension owns it: %s)', async (ownsFailure) => {
  document.body.innerHTML = '<div id="root"></div>';
  const record = vi.fn(() => ({ errorId: 'ERR-0000-0000-0000-0045' }));
  let extensionReporter: ActionFailureReporter | undefined;
  class ExtensionBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(error: unknown) {
      if (ownsFailure) extensionReporter?.record({ error, step: 'Open extension', operation: 'extension.render' });
    }
    render() { return this.state.failed ? <p>Extension unavailable</p> : this.props.children; }
  }
  function Fault(): never { throw new Error('private extension error'); }
  await act(async () => {
    ({ stopMountDetector } = mountRecoveringRenderer({
      document, createRoot: (node, options) => (root = createRoot(node, options)),
      app: <ExtensionBoundary><Fault /></ExtensionBoundary>,
      title: 'The application could not open.', reporter: { record }, renderIncident, bootIncident,
    }, { extensionRecovery: {
      ReporterProvider: ({ reporter, children }) => { extensionReporter = reporter; return children; },
      ownsRenderFailure: ({ errorBoundary }) => ownsFailure && errorBoundary instanceof ExtensionBoundary,
    } }));
  });
  expect(screen.getByText('Extension unavailable')).toBeVisible();
  expect(extensionReporter?.record).toBe(record);
  const incident = ownsFailure ? { step: 'Open extension', operation: 'extension.render' } : renderIncident;
  expect(record).toHaveBeenCalledExactlyOnceWith({ ...incident, error: expect.any(Error) });
});


it('contains a portal render failure and keeps controls outside its owner mounted', () => {
  const target = document.body.appendChild(document.createElement('section'));
  const { reporter, reports } = createRecordingReporter({
    ids: ['ERR-0000-0000-0000-0054'], iso: '2026-01-01T00:00:00Z',
  });
  function PortalContent(): never { throw new Error('private portal canary'); }
  render(<>
    <button>Open workspace</button>
    <KitErrorBoundary title="The workspace panel could not open."
      incident={{ reporter, step: 'Open workspace panel', operation: 'workspace.panel.render' }}>
      {createPortal(<PortalContent />, target)}
    </KitErrorBoundary>
  </>, { onCaughtError: () => undefined });
  expect(screen.getByRole('button', { name: 'Open workspace' })).toBeEnabled();
  expect(screen.getByRole('alert')).toHaveTextContent('ERR-0000-0000-0000-0054');
  expect(reports.map(report => report.context.incidentId)).toEqual(['ERR-0000-0000-0000-0054']);
});

it('lets visible recovery own initial render failure without marking the app mounted', () => {
  vi.useFakeTimers();
  const report = vi.fn();
  const stop = installWhiteScreenDetector({ reporter: report, minVisibleText: 1000, timeoutMs: 10 });
  function Fault(): never { throw new Error('failed while loading'); }
  try {
    render(<KitErrorBoundary><Fault /></KitErrorBoundary>, { onCaughtError: () => undefined });
    expect(screen.getByRole('alert')).toBeVisible();
    vi.advanceTimersByTime(10);
    expect(report).not.toHaveBeenCalled();
    expect(document.documentElement).not.toHaveAttribute('data-app-mounted');
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it.each([true, false])('controls development render replay with strictMode=%s', async strictMode => {
  document.body.innerHTML = '<div id="root"></div>';
  const renderApp = vi.fn(() => <p>Ready</p>);
  const App = renderApp;
  await act(async () => {
    ({ stopMountDetector } = mountRecoveringRenderer({
      document, createRoot: (node, options) => (root = createRoot(node, options)), app: <App />,
      title: 'Failed', reporter: { record: vi.fn() }, renderIncident, bootIncident,
    }, strictMode ? {} : { strictMode }));
  });
  expect(renderApp).toHaveBeenCalledTimes(strictMode ? 2 : 1);
});
