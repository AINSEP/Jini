import userEvent from '@testing-library/user-event';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { terminalReasonNotice, translateRunFrame } from '../../../core/run-events/entry.js';
import { notices } from '../../../core/run-events/__tests__/fixture.js';
import type { ChatMessage } from '../../../core/index.js';
import { clearExtEventRenderers, registerExtEventRenderer } from '../../ext-event-renderer-registry.js';
import { MessageRow } from '../MessageRow.js';

afterEach(() => { cleanup(); clearExtEventRenderers(); });

const failed: ChatMessage = { id: 'failed', role: 'assistant', content: 'Saved work.', runStatus: 'failed',
  events: [{ kind: 'ext', name: 'failure-card', data: { reason: 'Quota reached' } }] };
const renderer = () => <div role="status">Quota reached. Review the saved work.</div>;

it('lets a registered terminal explanation replace the generic footer while keeping the saved answer', () => {
  registerExtEventRenderer({ name: 'failure-card', renderer });
  const baseline = render(<MessageRow message={failed} />);
  expect(screen.getAllByRole('status')).toHaveLength(2);
  baseline.unmount();

  const unregister = registerExtEventRenderer({ name: 'failure-card', renderer }, {
    terminalNotice: ({ events }) => (events.at(-1) as { reason?: unknown })?.reason === 'Quota reached',
  });
  const treatment = render(<MessageRow message={failed} />);
  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(screen.getByRole('status')).toHaveTextContent('Quota reached. Review the saved work.');
  expect(screen.getByText('Saved work.')).toBeInTheDocument();
  treatment.unmount();
  unregister();
  render(<MessageRow message={failed} />);
  expect(screen.getByRole('status')).toHaveTextContent('This turn failed.');
});

it.each([false, 'throw'])('retains the terminal fallback when a renderer cannot own its explanation (%s)', refusal => {
  registerExtEventRenderer({ name: 'failure-card', renderer }, { terminalNotice: () => {
    if (refusal === 'throw') throw new Error('invalid extension data');
    return false;
  } });
  render(<MessageRow message={failed} />);
  expect(screen.getAllByRole('status')).toHaveLength(2);
  expect(screen.getByText('This turn failed.')).toBeInTheDocument();
});

it('says a recorded failure once and keeps exit details for Copy details', () => {
  const message: ChatMessage = { id: 'f', role: 'assistant', content: '', runStatus: 'failed', events: [{
    kind: 'status', code: 'AGENT_EXECUTION_FAILED', label: 'raw',
    failure: { code: 'AGENT_EXECUTION_FAILED', vendorMessage: 'Quota reached', exitCode: 7, stderrTail: 'stack line' },
  }] };
  render(<MessageRow message={message} />);
  expect(screen.getByRole('status')).toHaveTextContent('Quota reached (AGENT_EXECUTION_FAILED)');
  expect(screen.queryByText(/exit 7|stack line/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Copy details' })).toBeInTheDocument();
});

it('shows the last stderr line when a failure has no message of its own', () => {
  const message: ChatMessage = { id: 's', role: 'assistant', content: '', runStatus: 'failed', events: [{
    kind: 'status', code: 'AGENT_EXECUTION_FAILED', label: 'raw',
    failure: { code: 'AGENT_EXECUTION_FAILED', exitCode: 7, stderrTail: 'stack line\ndisk is full\n' },
  }] };
  render(<MessageRow message={message} />);
  expect(screen.getByRole('status')).toHaveTextContent('disk is full (AGENT_EXECUTION_FAILED)');
});

it('does not headline a failure with the line a CLI prints as it starts', () => {
  const message: ChatMessage = { id: 'n', role: 'assistant', content: '', runStatus: 'failed', events: [{
    kind: 'status', code: 'AGENT_EXECUTION_FAILED', label: 'raw',
    failure: { code: 'AGENT_EXECUTION_FAILED', exitCode: 7, stderrTail: 'Reading prompt from stdin...\n' },
  }] };
  render(<MessageRow message={message} />);
  expect(screen.getByRole('status')).toHaveTextContent('The run stopped unexpectedly.');
  expect(screen.getByRole('status')).not.toHaveTextContent('exit 7');
});

it('shows an output-limit notice below the saved partial answer', () => {
  const event = terminalReasonNotice({ reason: 'output_limit', notice: { kind: 'status', label: 'Tool step limit' } });
  expect(event).toMatchObject({ kind: 'status', code: 'output_limit' });
  render(<MessageRow message={{ id: 'partial', role: 'assistant', content: 'Partial answer.', runStatus: 'succeeded',
    events: event ? [{ kind: 'usage', outputTokens: 7 }, event] : [] }} showUsageLine />);
  expect(screen.getByText('Partial answer.')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('The response reached its output limit.');
  expect(screen.getByRole('note')).toHaveTextContent('Reply length limit reached');
});

it('explains a process exit in plain words and copies the recorded diagnostics', async () => {
  const user = userEvent.setup();
  const raw = JSON.stringify({ payload: { status: 'failed', code: 7, signal: 'SIGTERM', resumable: false } });
  const { events } = translateRunFrame({ kind: 'end', raw, notices });
  render(<MessageRow message={{ id: 'exit', role: 'assistant', content: 'Saved work.', runStatus: 'failed', events }} />);
  expect(screen.getByRole('status')).toHaveTextContent('The run stopped unexpectedly. You cannot continue it.');
  expect(screen.getByRole('status')).not.toHaveTextContent(/exit code|SIGTERM/);
  await user.click(screen.getByRole('button', { name: 'Copy details' }));
  expect(await navigator.clipboard.readText()).toContain('exit code 7, signal SIGTERM, resumable no');
});
