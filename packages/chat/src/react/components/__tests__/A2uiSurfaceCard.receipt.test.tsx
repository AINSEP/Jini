import { waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createLabCatalog } from '@jini-ai/protocol/a2ui';
import { createContext, useContext, useEffect } from 'react';
import { z } from 'zod/v3';
import { fakeChatSurfaces, renderWithChatSurfaces } from '../../__tests__/fake-chat-surfaces.js';
import type { ExpectChartDraw } from '../../surfaces.js';
import { A2uiSurfaceCard } from '../A2uiSurfaceCard.js';

const testClock = { nowMs: () => 0 };
const surface = (surfaceProperties: Record<string, unknown>) => [{ version: 'v1.0', createSurface: {
  surfaceId: 's1', catalogId: createLabCatalog({}).catalogId, surfaceProperties,
  components: [{ id: 'root', component: 'Text', text: 'hi' }],
} }];

const card = (events: unknown[], onAgentAction: (runId: string | undefined, message: unknown) => void, runStreaming = true) =>
  <A2uiSurfaceCard name="a2ui" clock={testClock} events={events} runStreaming={runStreaming} runSucceeded={false} runId="run-1" onAgentAction={onAgentAction} />;

describe('A2uiSurfaceCard render receipt', () => {
  it('reports a drawn surface once, and only when the surface asks', async () => {
    const asked = vi.fn();
    const events = surface({ renderReceipt: true });
    const view = renderWithChatSurfaces(card(events, asked));
    await waitFor(() => expect(asked).toHaveBeenCalledWith('run-1', expect.objectContaining({
      action: expect.objectContaining({ name: 'jini.surfaceMounted', surfaceId: 's1', context: { renderStatus: 'drawn' } }),
    })));
    view.rerender(card([...events], asked));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(asked).toHaveBeenCalledOnce();

    const notAsked = vi.fn();
    renderWithChatSurfaces(card(surface({}), notAsked));
    renderWithChatSurfaces(card(events, notAsked, false));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(notAsked).not.toHaveBeenCalled();
  });

  it('contains a synchronous receipt callback failure', async () => {
    const send = vi.fn(() => { throw new Error('The receipt could not be sent'); });
    const events = surface({ renderReceipt: true });
    const view = renderWithChatSurfaces(card(events, send));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    view.rerender(card([...events], send));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(send).toHaveBeenCalledOnce();
  });

  it('passes on what a registry chart says it drew, and claims nothing when charts cannot say', async () => {
    const DrawReport = createContext<ExpectChartDraw | null>(null);
    function TableChart() {
      const expectDraw = useContext(DrawReport);
      useEffect(() => { expectDraw?.()({ renderStatus: 'table', reason: 'no provider' }); }, []);
      return <table />;
    }
    const entry = { id: 'fixture.chart', propsSchema: z.object({}), Component: TableChart };
    const defaultRegistry = { list: () => [entry], resolveById: ({ id }: { id: string }) => id === entry.id ? entry : null };
    const events = surface({ renderReceipt: true });
    events[0]!.createSurface.components = [{ id: 'root', component: 'fixture.chart' }] as never;

    const told = vi.fn();
    renderWithChatSurfaces(card(events, told), { surfaces: fakeChatSurfaces({ interactiveUi: { defaultRegistry, DrawReportProvider: DrawReport.Provider } }) });
    await waitFor(() => expect(told).toHaveBeenCalledWith('run-1', expect.objectContaining({
      action: expect.objectContaining({ context: { renderStatus: 'table', reason: 'no provider' } }),
    })));

    const unknown = vi.fn();
    renderWithChatSurfaces(card(events, unknown), { surfaces: fakeChatSurfaces({ interactiveUi: { defaultRegistry } }) });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(unknown).not.toHaveBeenCalled();
  });
});
