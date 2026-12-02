import { fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createLabCatalog } from '@jini-ai/protocol/a2ui';
import { renderWithChatSurfaces } from '../../__tests__/fake-chat-surfaces.js';
import { A2uiSurfaceCard } from '../A2uiSurfaceCard.js';

it('recalculates and restores a chat calculator using the existing persisted event stream', () => {
  const events: unknown[] = [{ version: 'v1.0', createSurface: { surfaceId: 'trip', catalogId: createLabCatalog({}).catalogId,
    dataModel: { lodging: 180, transport: 120, people: 3 }, components: [
      { id: 'root', component: 'Column', children: ['lodging', 'share'] },
      { id: 'lodging', component: 'TextField', label: 'Lodging', variant: 'number', value: { path: '/lodging' } },
      { id: 'share', component: 'Text', text: { call: 'jini.numericFormula', args: {
        expression: { op: 'divide', left: { op: 'add', left: { input: 'a' }, right: { input: 'b' } }, right: { input: 'c' } },
        a: { path: '/lodging' }, b: { path: '/transport' }, c: { path: '/people' },
      } } },
    ] } }];
  const onDataModelChange = vi.fn(message => { events.push(message); });
  const props = { name: 'a2ui', runId: 'run-trip', events, runStreaming: false, runSucceeded: true, clock: { nowMs: () => 0 }, onDataModelChange };
  const mounted = renderWithChatSurfaces(<A2uiSurfaceCard {...props} />);
  expect(screen.getByText('100')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Lodging'), { target: { value: '240' } });
  expect(screen.getByText('120')).toBeInTheDocument();
  expect(onDataModelChange).toHaveBeenCalledTimes(1);
  mounted.unmount();
  renderWithChatSurfaces(<A2uiSurfaceCard {...props} events={JSON.parse(JSON.stringify(events))} />);
  expect(screen.getByText('120')).toBeInTheDocument();
  expect(screen.getByLabelText('Lodging')).toHaveValue(240);
});
