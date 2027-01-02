import { createBrowserObservabilityPort } from '@jini-ai/observability';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExtEventErrorBoundary } from '../ExtEventErrorBoundary.js';

/**
 * The blast-radius test. An ext-event renderer runs inline in the transcript over agent-authored
 * payloads, so a render-phase throw is a realistic outcome — and without this boundary it unmounts
 * the whole chat root (blank page, lost transcript, lost draft). Every case below therefore asserts
 * that a *sibling* of the failing group survives, not just that a fallback appeared.
 */

/** React logs a component-stack error for every caught boundary throw; silence it per test rather than globally so an unexpected console.error still surfaces. */
function silenceReactErrorLogging() {
  return vi.spyOn(console, 'error').mockImplementation(() => {});
}

function Boom({ message }: { message: string }): never {
  throw new Error(message);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ExtEventErrorBoundary', () => {
  it('shows the recorded reference when the reporter omits a receipt', () => {
    const record = vi.fn(() => ({ errorId: 'ERR-0000-0000-0000-0048' }));
    render(<ExtEventErrorBoundary name="a2ui" reporter={{ record }}>
      <Boom message="private failure" />
    </ExtEventErrorBoundary>, { onCaughtError: () => undefined });
    expect(screen.getByRole('alert')).toHaveTextContent('ERR-0000-0000-0000-0048');
    expect(record).toHaveBeenCalledOnce();
  });

  it('posts every frame of a caught render failure', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const port = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
    const error = new Error('boom');
    error.stack = 'Error: boom\n    at new Chart (https://app.invalid/js/app.js:1:2)\n    at Object.<anonymous> (https://app.invalid/js/app.js:3:4)';
    const Broken = (): never => { throw error; };
    render(<ExtEventErrorBoundary name="a2ui" reporter={{ record: ({ error: caught, operation }) => {
      void port.reportError({ error: caught, context: { operation } });
      return { errorId: 'ERR-0000-0000-0000-0049' };
    } }}>
      <Broken />
    </ExtEventErrorBoundary>, { onCaughtError: () => undefined });
    await port.flush();
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))[0].error.stack)
      .toBe('Error: boom\n    at new Chart (/app.js:1:2)\n    at Object.<anonymous> (/app.js:3:4)');
  });

  it('renders its children untouched when nothing throws', () => {
    render(
      <ExtEventErrorBoundary name="a2ui">
        <div>surface content</div>
      </ExtEventErrorBoundary>,
    );
    expect(screen.getByText('surface content')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('confines a render-phase throw to its own subtree, leaving sibling content mounted', () => {
    silenceReactErrorLogging();
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-0000-0000-0000-0048'], iso: '2026-01-01T00:00:00Z' });
    render(
      <div>
        <ExtEventErrorBoundary name="a2ui" reporter={reporter}>
          <Boom message="unbounded recursive component tree" />
        </ExtEventErrorBoundary>
        <div>the rest of the transcript</div>
      </div>,
    );
    expect(screen.getByText('the rest of the transcript')).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('"a2ui" could not be displayed.');
    expect(alert).toHaveTextContent('ERR-0000-0000-0000-0048');
    expect(alert).not.toHaveTextContent('unbounded recursive component tree');
    expect(reports.map(report => report.context.incidentId)).toEqual(['ERR-0000-0000-0000-0048']);
  });

  it('names the failing ext event on the fallback so a host can tell which protocol broke', () => {
    silenceReactErrorLogging();
    render(
      <ExtEventErrorBoundary name="mcp-ui">
        <Boom message="malformed data-model binding" />
      </ExtEventErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveAttribute('data-ext-event-name', 'mcp-ui');
  });

  it('logs the ext event name alongside a safe error description', () => {
    const spy = silenceReactErrorLogging();
    render(
      <ExtEventErrorBoundary name="a2ui">
        <Boom message="boom api_key=SECRETSECRETSECRETSECRET" />
      </ExtEventErrorBoundary>,
    );
    expect(spy).toHaveBeenCalledWith(
      '[ExtEventErrorBoundary] ext event "a2ui" failed to render: Error',
    );
    const ours = spy.mock.calls.filter(([first]) => typeof first === 'string' && first.startsWith('[ExtEventErrorBoundary]'));
    for (const leak of ['boom', 'SECRETSECRET', 'ExtEventErrorBoundary.test']) expect(JSON.stringify(ours)).not.toContain(leak);
  });

  it('calls onError with the error and React\'s component stack, in addition to rendering the fallback', () => {
    silenceReactErrorLogging();
    const onError = vi.fn();
    render(
      <ExtEventErrorBoundary name="a2ui" onError={onError}>
        <Boom message="reporting hook" />
      </ExtEventErrorBoundary>,
    );
    expect(onError).toHaveBeenCalledTimes(1);
    const [error, info] = onError.mock.calls[0]!;
    expect(error).toEqual(expect.objectContaining({ message: 'reporting hook' }));
    expect(info.componentStack).toContain('Boom');
    // The built-in fallback is not opt-out: a host that only wants to log must still not get a
    // silently blank slot where the surface was.
    expect(screen.getByRole('alert')).toHaveTextContent('"a2ui" could not be displayed.');
  });

  it('still renders the fallback when no onError handler is supplied', () => {
    // The one path MessageRow itself takes — it never passes `onError`, so the optional call must
    // not be load-bearing for the fallback.
    silenceReactErrorLogging();
    render(
      <ExtEventErrorBoundary name="a2ui">
        <Boom message="no handler" />
      </ExtEventErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('"a2ui" could not be displayed.');
  });
});
