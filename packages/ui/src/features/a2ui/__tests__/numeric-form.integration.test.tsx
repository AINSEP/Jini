import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createA2uiInterpreter, createLabCatalog, snapshotSurface } from '@jini-ai/protocol/a2ui';
import { A2uiSurfaceRenderer } from '../renderer.js';
import { InteractiveUiRegistry } from '../../interactive-ui/registry.js';

it('edits numeric fields, recalculates locally, and replays the saved update after reload', () => {
  const catalog = createLabCatalog({});
  const create = () => createA2uiInterpreter({ catalog, clock: { nowMs: () => 0 }, ids: { next: () => 'id' } });
  const interpreter = create();
  const raw = { version: 'v1.0', createSurface: { surfaceId: 'cost', catalogId: catalog.catalogId,
    dataModel: { amount: 180, people: 3 }, components: [
      { id: 'root', component: 'Column', children: ['amount', 'share'] },
      { id: 'amount', component: 'TextField', variant: 'number', label: 'Lodging', value: { path: '/amount' } },
      { id: 'share', component: 'Text', text: { call: 'jini.numericFormula', args: {
        expression: { op: 'divide', left: { input: 'amount' }, right: { input: 'people' } },
        amount: { path: '/amount' }, people: { path: '/people' },
      } } },
    ] } };
  interpreter.applyAgentMessage({ raw });
  const onDataModelChange = vi.fn();
  const registry = new InteractiveUiRegistry({ entries: [] });
  const mounted = render(<A2uiSurfaceRenderer interpreter={interpreter} surfaceId="cost" registry={registry} onDataModelChange={onDataModelChange} />);
  expect(screen.getByText('60')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Lodging'), { target: { value: '240' } });
  expect(screen.getByText('80')).toBeInTheDocument();
  expect(onDataModelChange).toHaveBeenCalledWith({ version: 'v1.0', updateDataModel: { surfaceId: 'cost', path: '/amount', value: 240 } });
  const restored = create();
  restored.applyAgentMessage({ raw: JSON.parse(JSON.stringify(snapshotSurface({ interpreter, surfaceId: 'cost' }))) });
  mounted.unmount();
  render(<A2uiSurfaceRenderer interpreter={restored} surfaceId="cost" registry={registry} />);
  expect(screen.getByLabelText('Lodging')).toHaveValue(240);
  expect(screen.getByText('80')).toBeInTheDocument();
});
