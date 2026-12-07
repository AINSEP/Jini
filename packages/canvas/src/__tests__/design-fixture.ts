import { vi } from 'vitest';
import { createDesignCanvas, type CanvasSnapshot, type DesignCanvas } from '../index.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';

export function designFixture() {
  const seed: CanvasSnapshot = {
    id: 'demo', revision: 0, startScreenId: 'start',
    screens: [
      { id: 'start', html: '<h1 data-agent-element="title">Old</h1><!-- keep -->', viewportWidth: 800, width: 800, height: 600, x: 0, y: 0 },
      { id: 'detail', html: '<p>Detail</p>', viewportWidth: 800, width: 800, height: 600, x: 850, y: 0 },
    ],
    hotspots: [], components: [], instances: [], tokens: [], items: [], drawing: [],
  };
  const store = createMemoryCanvasStore({ boards: [seed] });
  const principal = { id: 'owner', kind: 'user', roles: [] } as const;
  const dependencies = {
    principal, store, policy: { authorize: () => 'allow' as const },
    html: { elements: ({ html }: { html: string }) => {
      const opening = '<h1 data-agent-element="title">';
      const end = html.indexOf('</h1>');
      return end < 0 ? [] : [{ handle: 'title', start: 0, openEnd: opening.length, text: { start: opening.length, end } }];
    } },
    render: { render: async () => ({ mime: 'image/png' as const, bytes: Uint8Array.of(1) }) },
    output: { put: vi.fn(async () => 'artifact-1') },
  };
  const canvas = createDesignCanvas(dependencies);
  return {
    canvas, store, seed, dependencies,
    call: async (id: string, input: Record<string, unknown>, target: DesignCanvas = canvas) => {
      const registration = target.registrations.find(({ descriptor }) => descriptor.id === id);
      if (!registration) throw new Error('Missing test command');
      return registration.handler({ principal, run: { id: 'turn' }, executionId: 'execution', signal: new AbortController().signal, input: { boardId: 'demo', ...input } });
    },
  };
}
