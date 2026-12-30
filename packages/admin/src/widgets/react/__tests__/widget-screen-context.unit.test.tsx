import { afterEach, expect, it } from 'vitest';
import { renderHook, waitFor } from '../../../__tests__/fetch-query-support.js';
import { publishAgentScreenRoute, readAgentScreenContext, resetAgentScreenContext } from '../../../shell/lib/agent-screen-context.js';
import { createMemoryWidgetsApi } from '../../adapters/memory.js';
import { useWidgetInstanceEditor } from '../hooks/use-widget-instance-editor.hooks.js';

afterEach(resetAgentScreenContext);

const widget = { id: 'w1', workspaceId: 'ws', slug: 'hero', title: 'Hero', status: 'active' as const, widgetType: 'text' as const, config: {}, updatedAt: '2026-08-01T00:00:00.000Z', version: 1 };

it('tells the assistant which widget a list row opened, and forgets it on leaving', async () => {
  const api = createMemoryWidgetsApi({ widgets: [widget] });
  publishAgentScreenRoute({ path: '/widgets/hero', section: 'widgets', view: 'widget-editor' });
  // Both stable, as the wired hook's are: the editor controller is rebuilt when either changes.
  const params = { widgetId: 'hero', widgetType: null }, defaultConfig = () => ({});
  const editor = renderHook(() => useWidgetInstanceEditor({ params, api, defaultConfig }));
  await waitFor(() => expect(readAgentScreenContext()?.entry).toEqual({ kind: 'widget', id: 'w1', title: 'Hero', slug: 'hero', status: 'active' }));
  editor.unmount();
  expect(readAgentScreenContext()?.entry).toBeUndefined();
});
