// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { KitErrorBoundary, ownsKitRenderFailure } from '../../react/components/KitErrorBoundary.js';
import { installWhiteScreenDetector } from '../../features/observability/white-screen.js';
import { mountRenderer } from '../mount-renderer.js';

let root: Root | undefined;
afterEach(() => {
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
  const outsideOwner = vi.fn();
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
    mountRenderer({ document, createRoot: (node, options) => (root = createRoot(node, options)), app: <App /> }, {
      rootOptions: { onCaughtError: (error, info) => {
        if (!ownsKitRenderFailure(info)) outsideOwner(error);
      } },
      onMounted: () => document.documentElement.setAttribute('data-app-mounted', '1'),
      wrap: children => <KitErrorBoundary title="The application could not open."
        incident={{ reporter, step: 'Open application', operation: 'application.render' }}
        onError={() => { throw new Error('logging failed'); }}>{children}</KitErrorBoundary>,
    });
  });
  expect(document.documentElement.getAttribute('data-app-mounted')).toBe(initiallyBroken ? null : '1');
  if (!initiallyBroken) await act(async () => crash!());
  const alert = screen.getByRole('alert');
  expect(within(alert).getByRole('heading', { name: 'The application could not open.' })).toBeVisible();
  expect(alert).toHaveTextContent('ERR-0000-0000-0000-0042');
  expect(alert).not.toHaveTextContent('private-root-canary');
  expect(reports.map(report => report.context.incidentId)).toEqual(['ERR-0000-0000-0000-0042']);
  expect(entries).toHaveLength(1);
  expect(outsideOwner).not.toHaveBeenCalled();
  broken = false;
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(screen.getByText('Application ready')).toBeVisible();
  expect(document.documentElement).toHaveAttribute('data-app-mounted', '1');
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
