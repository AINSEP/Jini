import { waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createLabCatalog } from '@jini-ai/protocol/a2ui';
import { renderWithChatSurfaces } from '../../__tests__/fake-chat-surfaces.js';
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
});
