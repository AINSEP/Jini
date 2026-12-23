import { act, screen } from '@testing-library/react';
import { fakeChatSurfaces, renderWithChatSurfaces as renderWithSurfaces } from '../../__tests__/fake-chat-surfaces.js';
import { beforeEach, expect, it, vi } from 'vitest';
import type { McpUiHostProps } from '../../surfaces.js';
import {
  MCP_UI_EXPIRES_AT_META_KEY,
  MCP_UI_MIME_TYPE,
  type McpUiToolCallHandler,
} from '@jini-ai/protocol/mcp-ui';
import { fakeClock } from '../../hooks/__tests__/fake-surface-expiry-clock.js';
import { McpUiSurfaceCard } from '../McpUiSurfaceCard.js';

const fake = vi.hoisted(() => ({ host: vi.fn<(props: McpUiHostProps) => null>(() => null) }));
// The surfaces port supplies the MCP-UI host; this stub replaces the sandbox so tests drive its props boundary.
const StubHost = fake.host;
const renderWithChatSurfaces = (ui: Parameters<typeof renderWithSurfaces>[0]) => renderWithSurfaces(ui, { surfaces: fakeChatSurfaces({ mcpUi: { Host: StubHost } }) });
const deadline = 1_700_000_300_000;
const event = { type: 'resource', resource: { uri: 'ui://review/1', mimeType: MCP_UI_MIME_TYPE, text: '<p>Choose</p>', _meta: { [MCP_UI_EXPIRES_AT_META_KEY]: deadline } } };
const base = { name: 'mcp-ui', runStreaming: true, runSucceeded: false, runId: 'run', sandboxProxyUrl: new URL('https://sandbox.example.test/proxy.html') };
beforeEach(() => { fake.host.mockClear(); });

it.each([
  { events: [], answered: false, countdown: false },
  { events: [event], answered: false, countdown: true },
  { events: [event], answered: true, countdown: false },
  { events: [event, { ...event, resource: { ...event.resource, uri: 'ui://review/2' } }], answered: false, countdown: false },
])('starts a deadline only for a single unanswered surface: %j', ({ events, answered, countdown }) => {
  const clock = fakeClock(deadline - 2_000);
  renderWithChatSurfaces(<McpUiSurfaceCard {...base} events={events} answered={answered} expiryClock={clock.clock} />);
  expect(clock.liveTickers()).toBe(countdown ? 1 : 0);
  expect(screen.queryByRole('timer')?.textContent ?? null).toBe(countdown ? 'Expires in 0:02' : null);
});

it.each([
  { executor: false, observer: false },
  { executor: false, observer: true },
  { executor: true, observer: false },
  { executor: true, observer: true },
])('wraps the executor only when both delivery ports exist: %j', async ({ executor, observer }) => {
  const receipt = { delivered: true };
  const onToolCall = vi.fn<McpUiToolCallHandler>().mockResolvedValue(receipt);
  const onAnswered = vi.fn<() => void>();
  renderWithChatSurfaces(<McpUiSurfaceCard {...base} events={[event]} answered {...(executor ? { onToolCall } : {})} {...(observer ? { onAnswered } : {})} />);
  const forwarded = fake.host.mock.calls[0]![0].onToolCall;
  if (!executor) {
    expect(forwarded).toBeUndefined();
    expect(onAnswered).not.toHaveBeenCalled();
    return;
  }
  expect(forwarded === onToolCall).toBe(!observer);
  const call: Parameters<McpUiToolCallHandler>[0] = { name: 'answer', arguments: { choice: 'yes' } };
  expect(await forwarded!(call)).toBe(receipt);
  expect(onToolCall).toHaveBeenCalledWith(call);
  expect(onAnswered).toHaveBeenCalledTimes(observer ? 1 : 0);
});

it('reports only delivered results and propagates an executor rejection unchanged', async () => {
  const failure = new Error('delivery failed');
  const receipt = { delivered: false };
  const onToolCall = vi.fn<McpUiToolCallHandler>().mockResolvedValueOnce(receipt).mockRejectedValueOnce(failure);
  const onAnswered = vi.fn<() => void>();
  renderWithChatSurfaces(<McpUiSurfaceCard {...base} events={[event]} answered onToolCall={onToolCall} onAnswered={onAnswered} />);
  const forwarded = fake.host.mock.calls[0]![0].onToolCall!;
  const call: Parameters<McpUiToolCallHandler>[0] = { name: 'answer', arguments: {} };
  expect(await forwarded(call)).toBe(receipt);
  await expect(forwarded(call)).rejects.toBe(failure);
  expect(onAnswered).not.toHaveBeenCalled();
});

it('closes a card the person cancelled as "Cancelled" even when the refused write ends as a failed call', async () => {
  const lasting = { ...event, resource: { ...event.resource, _meta: {} } };
  const call = { name: 'reset_value', input: {} };
  const onToolCall = vi.fn<McpUiToolCallHandler>().mockResolvedValue({ delivered: true });
  const card = (result?: { content: string; isError: boolean }) => <McpUiSurfaceCard {...base} events={[lasting]}
    call={result ? { ...call, result } : call} onToolCall={onToolCall} onAnswered={() => {}} />;
  const view = renderWithChatSurfaces(card());
  await act(async () => { await fake.host.mock.calls.at(-1)![0].onToolCall!({ name: 'answer', arguments: { decision: 'cancel' } }); });
  view.rerender(card({ content: 'the human did not confirm the change. Nothing was changed.', isError: true }));
  expect(screen.getByRole('status').textContent).toBe('Cancelled');
});
