import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useConversation } from '../../hooks/useConversation.js';
import { createFakeChatTransport } from '../../hooks/testing/fake-transport.js';
import { createExtEventRendererRegistry } from '../../ext-event-renderer-registry.js';
import { JiniChatProvider } from '../JiniChatProvider.js';
import { terminalFailureError, terminalOutcomeNotice } from '../../../core/run-events/entry.js';
import { notices } from '../../../core/run-events/__tests__/fixture.js';
import { expect, it } from 'vitest';
import { MessageRow } from '../MessageRow.js';

it('renders the incident partial output and exactly one failure notice', () => {
  const partial = 'Need a repo-creation tool. Check the github plugin skill and capabilities.\n\nCreating the repo via the saved `github` credential.\n\nRepo created (private, `main`). Now the backup plan.';
  const view = render(<MessageRow message={{ id: 'm', role: 'assistant', content: partial, runStatus: 'failed', events: [{ kind: 'text', text: partial }, { kind: 'status', code: 'run_terminal', label: 'Stopped. Saved work is above.' }] }} />);
  expect(view.container.textContent).toContain('Now the backup plan.');
  expect(screen.getAllByText('Stopped. Saved work is above.')).toHaveLength(1);
  expect(screen.queryByText('This turn failed.')).toBeNull();
});


it('projects one plain notice and copies the typed run failure only on request', async () => {
  const user = userEvent.setup();
  const transport = createFakeChatTransport();
  const { result } = renderHook(() => useConversation({ transport }));
  await act(async () => { await result.current.sendMessage('Start'); });
  const error = Object.assign(new Error('Provider rejected the selected deployment'), {
    code: 'DEPLOYMENT_UNAVAILABLE', incidentId: 'ERR-1234-ABCD-5678-ABCD',
  });
  act(() => {
    transport.emit({ kind: 'raw', line: 'Upstream diagnostic 503' });
    transport.fail(error);
    transport.finish();
  });
  const message = result.current.messages.at(-1)!;
  expect(message.runStatus).toBe('failed');
  const view = render(<MessageRow message={message} />);
  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(screen.getByRole('status').textContent).toBe('This turn failed.');
  const evidence = [error.message, error.code, error.incidentId, 'Upstream diagnostic 503'];
  for (const value of evidence) expect(view.container.textContent).not.toContain(value);
  await user.click(screen.getByRole('button', { name: 'Copy details' }));
  const copied = await navigator.clipboard.readText();
  for (const value of evidence) expect(copied).toContain(value);
});

it('renders only the latest validated terminal slot after live and durable failure projections', async () => {
  const transport = createFakeChatTransport();
  const registry = createExtEventRendererRegistry();
  registry.register({ name: 'failure', renderer: ({ events }) => <p role="status">{String(events.at(-1))}</p> },
    { slotKey: ({ data }) => String(data), terminalNotice: ({ events }) => typeof events.at(-1) === 'string' });
  const { result } = renderHook(() => useConversation({ transport }));
  await act(async () => { await result.current.sendMessage('Start'); });
  act(() => {
    transport.emit({ kind: 'ext', name: 'failure', data: 'The assistant stopped.' });
    transport.fail(new Error('Provider rejected the deployment'));
    transport.finish([{ kind: 'ext', name: 'failure', data: 'The selected model is unavailable.' }]);
  });
  render(<JiniChatProvider transport={transport} extEventRendererRegistry={registry}>
    <MessageRow message={result.current.messages.at(-1)!} />
  </JiniChatProvider>);
  expect(screen.getAllByRole('status').map(node => node.textContent)).toEqual(['The selected model is unavailable.']);
});


it('keeps the plain terminal label when the daemon also reports process diagnostics', async () => {
  const user = userEvent.setup();
  const transport = createFakeChatTransport();
  const { result } = renderHook(() => useConversation({ transport }));
  await act(async () => { await result.current.sendMessage('Start'); });
  const raw = JSON.stringify({ runId: 'run-1', kind: 'end', payload: { status: 'failed', code: 1 } });
  act(() => {
    transport.emit(terminalOutcomeNotice({ raw, notices })!);
    transport.fail(terminalFailureError({ raw })!);
    transport.finish();
  });
  const view = render(<MessageRow message={result.current.messages.at(-1)!} />);
  expect(screen.getAllByRole('status').map(node => node.textContent)).toEqual(['Run failed']);
  expect(view.container.textContent).not.toContain('exit code');
  await user.click(screen.getByRole('button', { name: 'Copy details' }));
  expect(await navigator.clipboard.readText()).toContain('exit code 1, signal none, resumable no');
});


it('keeps saved terminal diagnostics behind Copy details on replay', async () => {
  const user = userEvent.setup();
  const detail = 'MODEL_DENIED ERR-1234-ABCD-5678-ABCD Provider rejected deployment';
  const view = render(<MessageRow message={{ id: 'replay', role: 'assistant', content: '', runStatus: 'failed',
    events: [{ kind: 'status', code: 'run_terminal', label: 'The model is unavailable.', detail }] }} />);
  expect(screen.getByRole('status').textContent).toBe('The model is unavailable.');
  expect(view.container.textContent).not.toContain(detail);
  await user.click(screen.getByRole('button', { name: 'Copy details' }));
  expect(await navigator.clipboard.readText()).toContain(detail);
});
