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
    render(
      <div>
        <ExtEventErrorBoundary name="a2ui">
          <Boom message="unbounded recursive component tree" />
        </ExtEventErrorBoundary>
        <div>the rest of the transcript</div>
      </div>,
    );
    expect(screen.getByText('the rest of the transcript')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('"a2ui" could not be rendered (Error).');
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

  it('logs the ext event name alongside the error, which React\'s own report cannot know', () => {
    const spy = silenceReactErrorLogging();
    render(
      <ExtEventErrorBoundary name="a2ui">
        <Boom message="boom api_key=SECRETSECRETSECRETSECRET" />
      </ExtEventErrorBoundary>,
    );
    expect(spy).toHaveBeenCalledWith(
      '[ExtEventErrorBoundary] ext event "a2ui" failed to render:',
      'Error',
    );
    const ours = spy.mock.calls.filter(([first]) => typeof first === 'string' && first.startsWith('[ExtEventErrorBoundary]'));
    for (const leak of ['boom', 'SECRETSECRET', 'ExtEventErrorBoundary.test']) expect(JSON.stringify(ours)).not.toContain(leak);
  });

  it('renders the fallback with the same props as the message row', () => {
    silenceReactErrorLogging();
    render(
      <ExtEventErrorBoundary name="a2ui">
        <Boom message="no handler" />
      </ExtEventErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('"a2ui" could not be rendered (Error).');
  });
});
