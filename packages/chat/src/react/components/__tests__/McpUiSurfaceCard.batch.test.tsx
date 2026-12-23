/** One batched call can show several cards. Each closed card reads its own item's outcome. */
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_UI_BATCH_ITEM_META_KEY, MCP_UI_MIME_TYPE } from '@jini-ai/protocol/mcp-ui';
import { renderWithChatSurfaces } from '../../__tests__/fake-chat-surfaces.js';
import { MCP_UI_EXT_EVENT_NAME, McpUiSurfaceCard, mcpUiSurfaceSlotKey } from '../McpUiSurfaceCard.js';
import { clearExtEventRenderers, registerExtEventRenderer } from '../../ext-event-renderer-registry.js';
import type { ChatMessage } from '../../../core/index.js';
import { MessageRow } from '../MessageRow.js';

const SANDBOX_URL = new URL('https://sandbox.example.test/sandbox_proxy.html');
const BASE_PROPS = { name: MCP_UI_EXT_EVENT_NAME, runStreaming: false, runSucceeded: true, runId: 'run-1', sandboxProxyUrl: SANDBOX_URL } as const;
const CANCELLED = { cancelled: true, note: 'the human declined this' };

function card(item?: number) {
  return { type: 'resource', resource: { uri: `ui://confirm/${item ?? 'old'}`, mimeType: MCP_UI_MIME_TYPE, text: '<form></form>',
    ...(item === undefined ? {} : { _meta: { [MCP_UI_BATCH_ITEM_META_KEY]: item } }) } };
}

function batch(results: readonly unknown[]): string {
  return JSON.stringify({ output: { batch: true, outcome: 'partial_failure', total: results.length, results } });
}

function closedLabel({ content, item }: { content: string; item?: number }): string | null | undefined {
  const view = renderWithChatSurfaces(<McpUiSurfaceCard {...BASE_PROPS} events={[card(item)]}
    call={{ id: 'reset', name: 'reset_values', input: {}, result: { content, isError: false } }} />);
  const label = view.container.querySelector('.mcpui-surface-card-closed')?.textContent;
  view.unmount();
  return label;
}

afterEach(() => {
  clearExtEventRenderers();
});

describe('McpUiSurfaceCard for a batched call', () => {
  it('labels each of three cards with its own item outcome', () => {
    const content = batch([
      { index: 0, ok: true, result: CANCELLED },
      { index: 1, ok: true, result: { reset: true } },
      { index: 2, ok: true, result: { cancelled: false, reason: 'expired' } },
    ]);
    expect([0, 1, 2].map((item) => closedLabel({ content, item }))).toEqual(['Cancelled', 'Answered', 'This question expired']);
  });

  it('labels a failed item without a known answer as Done', () => {
    const content = batch([{ index: 0, ok: false, error: 'the change was not confirmed' }, { index: 1, ok: true, result: CANCELLED }]);
    expect(closedLabel({ content, item: 0 })).toBe('Done');
  });

  it('labels a single cancel read through the outer result as Cancelled', () => {
    expect(closedLabel({ content: JSON.stringify({ output: CANCELLED }) })).toBe('Cancelled');
    expect(closedLabel({ content: JSON.stringify(CANCELLED) })).toBe('Cancelled');
  });

  it.each([
    ['as many cancelled items as cards', [true, true, true, false], 'Cancelled'],
    ['every item cancelled', [true, true, true, true], 'Cancelled'],
    ['fewer cancelled items than cards', [true, false, false, false], 'Done'],
  ])('labels unlinked cards of a saved chat with %s', (_name, cancelled, expected) => {
    registerExtEventRenderer({
      name: MCP_UI_EXT_EVENT_NAME,
      renderer: (props) => <McpUiSurfaceCard {...props} sandboxProxyUrl={SANDBOX_URL} />,
    }, { slotKey: mcpUiSurfaceSlotKey });
    const content = batch(cancelled.map((value, index) => ({ index, ok: true, result: value ? CANCELLED : { reset: true } })));
    const message: ChatMessage = { id: 'saved', role: 'assistant', content: '', runStatus: 'succeeded', events: [
      { kind: 'tool_use', id: 'reset', name: 'reset_values', input: {} },
      ...['a', 'b', 'c'].map((uri) => ({ kind: 'ext' as const, name: MCP_UI_EXT_EVENT_NAME,
        data: { type: 'resource', resource: { uri: `ui://confirm/${uri}`, mimeType: MCP_UI_MIME_TYPE, text: '<form></form>' } } })),
      { kind: 'tool_result', toolUseId: 'reset', content, isError: false },
    ] };
    const { container } = renderWithChatSurfaces(<MessageRow message={message} />);
    expect([...container.querySelectorAll('.mcpui-surface-card-closed')].map((node) => node.textContent))
      .toEqual([expected, expected, expected]);
  });
});
