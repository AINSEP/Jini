// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { lazy, Suspense, useState } from 'react';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { defineErrorSentences } from '@jini-ai/core/errors/sentences';
import { defineErrorScope } from '@jini-ai/core/errors/bindings';
import * as chunkRecovery from '@jini-ai/core/stale-chunk';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { KitErrorBoundary, uiActionFailure, type KitErrorBoundaryProps } from '../../components/KitErrorBoundary.js';

const failure = new Error('private renderer canary');

function Bomb({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw failure;
  return <div>fine</div>;
}

describe('KitErrorBoundary', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('renders children when nothing throws', () => {
    render(
      <KitErrorBoundary>
        <div>fine</div>
      </KitErrorBoundary>,
    );
    expect(screen.getByText('fine')).toBeTruthy();
  });

  it('shows the fallback and calls onError when a child throws', () => {
    const onError = vi.fn();
    render(
      <KitErrorBoundary onError={onError}>
        <Bomb shouldThrow />
      </KitErrorBoundary>,
    );
    const [alert] = screen.getAllByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(within(alert!).getByText('Something went wrong loading this view.', { selector: 'p' })).toBeVisible();
    expect(within(alert!).getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(onError.mock.calls).toEqual([[failure]]);
    expect(onError.mock.calls[0]![0]).toBe(failure);
  });

  it('does not throw when onError is omitted (defaults to a no-op)', () => {
    expect(() =>
      render(
        <KitErrorBoundary>
          <Bomb shouldThrow />
        </KitErrorBoundary>,
      ),
    ).not.toThrow();
  });

  it('clears a failed boundary when resetKey changes, without remounting healthy children', () => {
    let mounts = 0;
    function Child({ broken }: { broken: boolean }) {
      useState(() => mounts++);
      return <Bomb shouldThrow={broken} />;
    }
    const view = (resetKey: string, broken: boolean) => <KitErrorBoundary resetKey={resetKey}><Child broken={broken} /></KitErrorBoundary>;
    const { rerender } = render(view('a', false));
    rerender(view('b', false));
    expect(mounts).toBe(1);
    rerender(view('b', true));
    expect(screen.getByRole('alert')).toBeVisible();
    rerender(view('c', false));
    expect(screen.getByText('fine')).toBeVisible();
  });

  it('supports custom title/retryLabel text', () => {
    render(
      <KitErrorBoundary title="Custom title" retryLabel="Retry now">
        <Bomb shouldThrow />
      </KitErrorBoundary>,
    );
    expect(screen.getByText('Custom title')).toBeTruthy();
    expect(screen.getByText('Retry now')).toBeTruthy();
  });

  it('clears the incident and restores children even when the observer throws', async () => {
    const user = userEvent.setup();
    const reporter = createRecordingReporter({ ids: ['ERR-0000-0000-0000-0041'], iso: '2026-01-01T00:00:00Z' });
    const onError = vi.fn(() => { throw new Error('observer offline'); });
    function Harness() {
      const [broken, setBroken] = useState(true);
      return <>
        <button onClick={() => setBroken(false)}>Fix source</button>
        <KitErrorBoundary title="The editor could not open." onError={onError}
          incident={{ reporter: reporter.reporter, operation: 'editor.open', step: 'Open editor' }}>
          <Bomb shouldThrow={broken} />
        </KitErrorBoundary>
      </>;
    }
    render(<Harness />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('ERR-0000-0000-0000-0041');
    expect(alert).not.toHaveTextContent(failure.message);
    expect(reporter.reports.map(report => report.context.incidentId)).toEqual(['ERR-0000-0000-0000-0041']);
    expect(onError).toHaveBeenCalledTimes(1);
    // The boundary re-renders its (still-throwing) children and catches
    // again — this confirms retry actually clears local error state rather
    // than getting stuck.
    // This test now fixes the source before retrying and verifies that the children return.
    await user.click(screen.getByRole('button', { name: 'Fix source' }));
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('fine')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the record-only incident reference and resets after the host retry fixes the source', async () => {
    const record = vi.fn(() => ({ errorId: 'ERR-0000-0000-0000-0041' }));
    const incident = { reporter: { record }, step: 'Open editor', operation: 'editor.open' };
    function Harness() {
      const [broken, setBroken] = useState(true);
      return <KitErrorBoundary title="The editor could not open." incident={incident} onRetry={() => setBroken(false)}>
        <Bomb shouldThrow={broken} />
      </KitErrorBoundary>;
    }
    render(<Harness />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Error reference: ERR-0000-0000-0000-0041');
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('fine')).toBeVisible();
    expect(record).toHaveBeenCalledOnce();
  });

  it('loads a fresh lazy component after a transient import rejection', async () => {
    const load = vi.fn<() => Promise<{ default: () => string }>>()
      .mockRejectedValueOnce(new Error('View temporarily unavailable'))
      .mockResolvedValueOnce({ default: () => 'Editor loaded' });
    function Harness() {
      const [{ View, attempt }, setAttempt] = useState(() => ({ View: lazy(load), attempt: 0 }));
      return <KitErrorBoundary recoverLoad onRetry={() => setAttempt({ View: lazy(load), attempt: attempt + 1 })}>
        <Suspense fallback="Loading editor"><View key={attempt} /></Suspense>
      </KitErrorBoundary>;
    }
    render(<Harness />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('View temporarily unavailable');
    expect(load).toHaveBeenCalledOnce();
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Editor loaded')).toBeVisible();
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([true, false])('offers a document reload for a stale lazy chunk and never reloads by itself (recoverLoad %s)', async recoverLoad => {
    const automatic = vi.spyOn(chunkRecovery, 'tryReloadStaleChunk').mockReturnValue(false);
    const reload = vi.spyOn(chunkRecovery, 'reloadCurrentTab').mockImplementation(() => {});
    const retry = vi.fn();
    const View = lazy(async () => { throw new Error('Unable to preload CSS for /assets/editor-old.css'); });
    render(<KitErrorBoundary recoverLoad={recoverLoad} appName="Sample Workspace" onRetry={retry}>
      <Suspense fallback="Loading editor"><View /></Suspense>
    </KitErrorBoundary>);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Sample Workspace was updated');
    expect(alert).toHaveTextContent('Unable to preload CSS for /assets/editor-old.css');
    expect(automatic).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(within(alert).getAllByRole('button')).toEqual([within(alert).getByRole('button', { name: 'Reload' })]);
    await userEvent.click(within(alert).getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledExactlyOnceWith(window);
    expect(retry).not.toHaveBeenCalled();
  });

  it('requires task-specific copy for an incident boundary', () => {
    expectTypeOf<{ children: null; incident: { step: string; operation: string } }>().not.toExtend<KitErrorBoundaryProps>();
    expectTypeOf<{ children: null }>().toExtend<KitErrorBoundaryProps>();
  });
});


it('keeps catalog-approved action copy without making a refusal into an incident', () => {
  class DraftTooLarge extends Error {}
  const catalog = createErrorCatalog({
    sentences: [defineErrorSentences({ domain: 'SKILLS', codes: {
      SKILLS_TOO_LARGE: {
        status: 413, retryable: false, message: 'Reduce the skill body before saving.', action: 'Reduce the body.',
        audience: 'anyone',
      },
    } })],
    scopes: [defineErrorScope({ scope: 'skills', bindings: [
      { error: DraftTooLarge, code: 'SKILLS_TOO_LARGE', text: { mode: 'sentence' } },
    ] })],
  });
  const { reporter, reports, entries } = createRecordingReporter({ ids: [], iso: '2026-01-01T00:00:00Z' }, { catalog });
  expect(uiActionFailure({
    error: new DraftTooLarge('private draft data'), operation: 'skills.save', step: 'Save skill',
    message: 'The skill could not be saved. Try saving it again.',
  }, { reporter })).toBe('Reduce the skill body before saving.');
  expect(reports).toEqual([]);
  expect(entries).toEqual([]);
});
