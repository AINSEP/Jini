/** One batched call can show several cards, and its result holds one outcome per item. */
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_UI_MIME_TYPE } from '@jini-ai/protocol/mcp-ui';
import { renderWithChatSurfaces } from '../../__tests__/fake-chat-surfaces.js';
import { MCP_UI_EXT_EVENT_NAME, McpUiSurfaceCard, mcpUiSurfaceSlotKey } from '../McpUiSurfaceCard.js';
import { clearExtEventRenderers, registerExtEventRenderer } from '../../ext-event-renderer-registry.js';
import type { ChatMessage } from '../../../core/index.js';
import { MessageRow } from '../MessageRow.js';

const SANDBOX_URL = new URL('https://sandbox.example.test/sandbox_proxy.html');
const BASE_PROPS = { name: MCP_UI_EXT_EVENT_NAME, runStreaming: false, runSucceeded: true, runId: 'run-1', sandboxProxyUrl: SANDBOX_URL } as const;
const CANCELLED = { cancelled: true, note: 'the human declined this' };

const card = (uri: string) => ({ type: 'resource', resource: { uri: `ui://confirm/${uri}`, mimeType: MCP_UI_MIME_TYPE, text: '<form></form>' } });

function batch(results: readonly unknown[]) {
  return { batch: true, outcome: 'partial_failure', total: results.length, results };
}

function closedLabel({ result }: { result: unknown }): string | null | undefined {
  const view = renderWithChatSurfaces(<McpUiSurfaceCard {...BASE_PROPS} events={[card('one')]}
    call={{ id: 'reset', name: 'reset_values', input: {}, result: { content: JSON.stringify(result), isError: false } }} />);
  const label = view.container.querySelector('.mcpui-surface-card-closed')?.textContent;
  view.unmount();
  return label;
}

afterEach(() => {
  clearExtEventRenderers();
});

describe('McpUiSurfaceCard for a batched call', () => {
  it('reads the batch shape directly and under the outer envelope', () => {
    const result = batch([{ index: 0, ok: true, result: CANCELLED }]);
    expect(closedLabel({ result })).toBe('Cancelled');
    expect(closedLabel({ result: { output: result } })).toBe('Cancelled');
  });

  it('labels a single cancel read through the outer result as Cancelled', () => {
    expect(closedLabel({ result: { output: CANCELLED } })).toBe('Cancelled');
    expect(closedLabel({ result: CANCELLED })).toBe('Cancelled');
  });

  it.each([
    ['as many cancelled items as cards', [true, true, true, false], 'Cancelled'],
    ['every item cancelled', [true, true, true, true], 'Cancelled'],
    ['fewer cancelled items than cards', [true, false, false, false], 'Done'],
    ['no item cancelled', [false, false, false, false], 'Done'],
  ])('labels the cards of a saved chat with %s', (_name, cancelled, expected) => {
    registerExtEventRenderer({
      name: MCP_UI_EXT_EVENT_NAME,
      renderer: (props) => <McpUiSurfaceCard {...props} sandboxProxyUrl={SANDBOX_URL} />,
    }, { slotKey: mcpUiSurfaceSlotKey });
    const content = JSON.stringify({ output: batch(cancelled.map((value, index) => ({ index, ok: true, result: value ? CANCELLED : { reset: true } }))) });
    const message: ChatMessage = { id: 'saved', role: 'assistant', content: '', runStatus: 'succeeded', events: [
      { kind: 'tool_use', id: 'reset', name: 'reset_values', input: {} },
      ...['a', 'b', 'c'].map((uri) => ({ kind: 'ext' as const, name: MCP_UI_EXT_EVENT_NAME, data: card(uri) })),
      { kind: 'tool_result', toolUseId: 'reset', content, isError: false },
    ] };
    const { container } = renderWithChatSurfaces(<MessageRow message={message} />);
    expect([...container.querySelectorAll('.mcpui-surface-card-closed')].map((node) => node.textContent))
      .toEqual([expected, expected, expected]);
  });
});
