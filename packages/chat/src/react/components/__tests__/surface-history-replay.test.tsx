import { screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { a2uiSurfaceIdOf, createLabCatalog } from '@jini-ai/protocol/a2ui';
import { createChartProviderRegistry } from '@jini-ai/ui/charts';
import { createChartInteractiveRegistry } from '@jini-ai/ui/charts/react';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import type { RunAgentPayload } from '@jini-ai/protocol';
import { createConditionalHistoryRead } from '../../../core/assistant-client/messages.js';
import { runContentFromEvents, runEventsForSave, translateRunAgentPayload } from '../../../core/run-events/entry.js';
import { createChatHistoryStore } from '../../../store/runtime/chat-history-store.js';
import { createChatRunLedger } from '../../../store/runtime/run-ledger.js';
import { runtimeFixture } from '../../../store/runtime/__tests__/runtime-fixture.js';
import { A2uiSurfaceCard } from '../A2uiSurfaceCard.js';
import { MessageRow } from '../MessageRow.js';
import { registerExtEventRenderer } from '../../ext-event-renderer-registry.js';
import { renderWithChatSurfaces } from '../../__tests__/fake-chat-surfaces.js';
import { hostChatSurfaces } from '../../__tests__/host-chat-surfaces.js';

const clock = { nowMs: () => 42 };
const catalogId = createLabCatalog({}).catalogId;
const rows = [{ month: 'April', total: 7 }];
const scope = { scopeId: 'scope', ownerKind: 'user', ownerId: 'owner' } as const;
const run = { conversationId: 'csv', messageId: 'answer', runId: 'daemon-1' };

function runOutput() {
  const payloads: RunAgentPayload[] = [
    { type: 'text_delta', delta: 'CSV totals' },
    { type: 'a2ui', message: { version: 'v1.0', createSurface: { surfaceId: 'totals', catalogId, components: [
      { id: 'root', component: 'native.data-table', columns: [{ key: 'month', label: 'Month' }, { key: 'total', label: 'Total' }], rows },
    ] } } },
    { type: 'text_delta', delta: 'Chart follows' },
    { type: 'a2ui', message: { version: 'v1.0', createSurface: { surfaceId: 'bar', catalogId, components: [
      { id: 'root', component: 'recharts.bar-chart', data: rows, categoryKey: 'month', valueKey: 'total' },
    ] } } },
    { type: 'text_delta', delta: 'End of report' },
  ];
  return payloads.map(payload => translateRunAgentPayload({ payload })!);
}

function registerSurface() {
  const providers = createChartProviderRegistry({ providers: [{
    id: 'test-chart', kinds: ['bar'], enabled: true,
    load: async () => ({ mount: ({ element, spec }) => {
      // Exercise the host's chart provider port while checking the actual replayed chart data.
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Monthly totals');
      const bar = document.createElementNS(svg.namespaceURI, 'rect');
      bar.setAttribute('height', String(spec.data[0]?.total));
      svg.append(bar);
      element.append(svg);
      return { update() {}, destroy() { svg.remove(); } };
    } }),
  }] });
  const registry = createChartInteractiveRegistry({ registry: DEFAULT_INTERACTIVE_UI_REGISTRY, providers });
  return registerExtEventRenderer(
    { name: 'a2ui', renderer: props => <A2uiSurfaceCard {...props} clock={clock} registry={registry} /> },
    { slotKey: ({ data }) => a2uiSurfaceIdOf({ message: data }) },
  );
}

async function assertReport() {
  const table = screen.getByRole('columnheader', { name: 'Month' }).closest('table')!;
  expect(table).toHaveTextContent('April7');
  const chart = await screen.findByRole('img', { name: 'Monthly totals' });
  expect(chart.querySelector('rect')).toHaveAttribute('height', '7');
  const start = screen.getByText('CSV totals');
  const between = screen.getByText('Chart follows');
  const end = screen.getByText('End of report');
  expect(start.compareDocumentPosition(table)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(table.compareDocumentPosition(between)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(between.compareDocumentPosition(chart)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(chart.compareDocumentPosition(end)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
}

it('replays the inline table and chart from the settled SQL history response', async () => {
  const fixture = runtimeFixture();
  const unregister = registerSurface();
  try {
    const required = { kernel: fixture.kernel, scope, isDaemonRunId: () => true };
    const history = createChatHistoryStore(required, { now: clock.nowMs });
    await history.create({ id: run.conversationId });
    const message = await history.appendMessage({ conversationId: run.conversationId, message: {
      id: run.messageId, role: 'assistant', content: '', runId: run.runId, runStatus: 'running',
    } });
    const events = runOutput();
    const content = runContentFromEvents({ events });
    const live = renderWithChatSurfaces(<MessageRow message={{ ...message!, content, events }} runStreaming />, { surfaces: hostChatSurfaces() });
    await assertReport();
    live.unmount();

    const ledger = createChatRunLedger(required);
    expect(await ledger.settle({ ...run, content, events: runEventsForSave({ events }), status: 'succeeded', endedAt: 42 })).toBe(true);
    // A metadata-only history response reproduces the missing cards while keeping the text.
    const [textOnly] = await history.messages({ conversationId: run.conversationId }, { includeEvents: false });
    const fallback = renderWithChatSurfaces(<MessageRow message={textOnly!} />, { surfaces: hostChatSurfaces() });
    expect(screen.getByText('CSV totals')).toBeInTheDocument();
    expect(screen.getByText('End of report')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('img', { name: 'Monthly totals' })).toBeNull();
    fallback.unmount();

    const read = createConditionalHistoryRead({ read: async ({ conversationId }) => {
      let json = '';
      for await (const chunk of await history.messagesJson!({ conversationId })) json += chunk;
      return new Response(json).json();
    } });
    const [loaded] = await read({ conversationId: run.conversationId });
    renderWithChatSurfaces(<MessageRow message={loaded!} />, { surfaces: hostChatSurfaces() });
    await waitFor(() => expect(screen.getByText('End of report')).toBeInTheDocument());
    await assertReport();
  } finally {
    unregister();
    fixture.close();
  }
});
