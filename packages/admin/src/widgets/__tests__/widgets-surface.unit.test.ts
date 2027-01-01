import { describe, expect, it, vi } from 'vitest';
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import { createWidgetRegionsController } from '../controllers/regions.controller.js';
import { widgetApiError, resolveWidgetRegionSaveError } from '../rules.js';
import { widgetsEnglish } from '../messages.en.js';
import { widgetsModule } from '../widgets.module.js';
import { widgetsApiToken, widgetsEventsToken, widgetsNavigationToken } from '../ports.js';
import { createHttpWidgetsApi, type WidgetsTransportPort } from '../adapters/http.js';
import { createMemoryWidgetsApi } from '../adapters/memory.js';

function recordingTransport() {
  const calls: { path: string; method: string; body?: unknown }[] = [];
  const transport: WidgetsTransportPort = {
    async request<T>(required: { path: string; method: 'GET' | 'POST' | 'PUT'; body?: unknown }) { calls.push(required); return { echoed: required.path } as T; },
    url: ({ path }) => path,
  };
  return { transport, calls };
}

describe('createHttpWidgetsApi', () => {
  it('maps widget and region operations onto the existing routes and bodies', async () => {
    const { transport, calls } = recordingTransport();
    const api = createHttpWidgetsApi({ transport, basePath: '/ws/' });
    await api.getWidget({ id: 'w 1' });
    await api.createWidget({ widgetType: 'text', title: 'Hello', config: {} });
    await api.updateWidget({ id: 'w1', baseVersion: 2, config: { body: 'x' } });
    await api.updateWidget({ id: 'w1', baseVersion: 3, config: {}, title: 'Renamed' });
    await api.listWidgetRegions({});
    await api.bindWidgetRegion({ regionKey: 'footer' });
    await expect(api.getWidgetRegion({ regionKey: 'foot er' })).resolves.toEqual({ echoed: '/ws/widgets/regions/foot%20er' });
    await api.mutateWidgetRegionPlacements({ regionKey: 'footer', baseVersion: 4, placements: [] });
    expect(calls).toEqual([
      { path: '/ws/widgets/w%201', method: 'GET' },
      { path: '/ws/widgets', method: 'POST', body: { widgetType: 'text', title: 'Hello', config: {} } },
      { path: '/ws/widgets/w1', method: 'PUT', body: { baseVersion: 2, config: { body: 'x' } } },
      { path: '/ws/widgets/w1', method: 'PUT', body: { baseVersion: 3, config: {}, title: 'Renamed' } },
      { path: '/ws/widgets/regions', method: 'GET' },
      { path: '/ws/widgets/regions', method: 'POST', body: { regionKey: 'footer' } },
      { path: '/ws/widgets/regions/foot%20er', method: 'GET' },
      { path: '/ws/widgets/regions/footer', method: 'PUT', body: { baseVersion: 4, placements: [] } },
    ]);
  });
});

describe('createHttpWidgetsApi cancellation', () => {
  it('refuses an aborted request before it reaches the host transport', () => {
    const { transport, calls } = recordingTransport();
    const abort = new AbortController(); abort.abort();
    // The guard runs before the transport is touched, so it throws synchronously.
    expect(() => createHttpWidgetsApi({ transport, basePath: '/ws' }).getWidget({ id: 'w1' }, { signal: abort.signal })).toThrow('This operation was aborted');
    expect(calls).toEqual([]);
  });
});

describe('createMemoryWidgetsApi regions', () => {
  it('refuses to bind a region that already has a binding row', async () => {
    const api = createMemoryWidgetsApi({ regions: [{ workspaceId: 'fake-ws', regionKey: 'footer', areaEntryId: 'a1', updatedAt: 'then', placementCount: 0 }] });
    await expect(api.bindWidgetRegion({ regionKey: 'footer' })).rejects.toMatchObject({ code: 'WIDGETS_REGION_BOUND' });
  });

  it('honours an aborted signal when listing regions', async () => {
    const abort = new AbortController(); abort.abort();
    await expect(createMemoryWidgetsApi({}).listWidgetRegions({}, { signal: abort.signal })).rejects.toThrow(abort.signal.reason.message);
  });
});

describe('widget regions controller', () => {
  it('describes a plain load failure with its own message', async () => {
    const api = { ...createMemoryWidgetsApi({}), listWidgetRegions: () => Promise.reject(new AdminApiError({ message: 'regions offline', status: 503 })) };
    const controller = createWidgetRegionsController({ api });
    await controller.load({});
    expect(controller.getSnapshot().error).toBe('regions offline');
  });

  it('ignores a bind with a blank region key', async () => {
    const api = createMemoryWidgetsApi({});
    const bind = vi.spyOn(api, 'bindWidgetRegion');
    const controller = createWidgetRegionsController({ api });
    controller.setNewRegionKey({ value: '   ' });
    await controller.bind({});
    expect(bind).not.toHaveBeenCalled();
    expect(controller.getSnapshot().binding).toBe(false);
  });

  it('describes a plain bind failure with its own message', async () => {
    const api = { ...createMemoryWidgetsApi({}), bindWidgetRegion: () => Promise.reject(new AdminApiError({ message: 'bind transport down', status: 503 })) };
    const controller = createWidgetRegionsController({ api });
    controller.setNewRegionKey({ value: 'header' });
    await controller.bind({});
    expect(controller.getSnapshot()).toMatchObject({ error: 'bind transport down', binding: false, newRegionKey: 'header' });
  });

  it('shows the translated fallback, not the raw message, for a load or bind failure without an API status', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const navigate = vi.fn();
    const api = {
      ...createMemoryWidgetsApi({}),
      listWidgetRegions: () => Promise.reject(new TypeError('secret-host refused')),
      bindWidgetRegion: () => Promise.reject(new Error('token=abc leaked')),
    };
    const controller = createWidgetRegionsController({ api }, { t: key => `fr:${key}`, navigate });
    await controller.load({});
    expect(controller.getSnapshot()).toMatchObject({ regions: null, error: 'fr:failed to load regions' });
    controller.setNewRegionKey({ value: 'sidebar' });
    await controller.bind({});
    expect(controller.getSnapshot()).toMatchObject({ error: 'fr:bind failed', binding: false, newRegionKey: 'sidebar' });
    expect(navigate).not.toHaveBeenCalled();
    const logged = warn.mock.calls.map(args => args.map(String).join(' '));
    expect(logged).toHaveLength(2);
    expect(logged[0]).toContain('TypeError');
    expect(logged[1]).toContain('Error');
    expect(logged.join(' ')).not.toMatch(/secret-host|token=abc/);
    warn.mockRestore();
  });

  it('keeps the typed key and reports a failed bind without navigating', async () => {
    const api = createMemoryWidgetsApi({ regions: [{ workspaceId: 'fake-ws', regionKey: 'footer', areaEntryId: 'a1', updatedAt: 'then', placementCount: 0 }] });
    const navigate = vi.fn();
    const controller = createWidgetRegionsController({ api }, { navigate });
    controller.setNewRegionKey({ value: 'footer' });
    await controller.bind({});
    expect(controller.getSnapshot()).toMatchObject({ newRegionKey: 'footer', binding: false, error: 'Region already bound' });
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('widgets rules and messages', () => {
  it('adopts a host error that carries a numeric status as an API error', () => {
    const hostError = Object.assign(new Error('gone'), { status: 410, code: 'WIDGETS_GONE' });
    const adopted = widgetApiError({ error: hostError });
    expect(adopted).toBeInstanceOf(AdminApiError);
    expect(adopted).toMatchObject({ message: 'gone', status: 410, code: 'WIDGETS_GONE' });
    expect(widgetApiError({ error: new Error('plain') })).toBeNull();
  });

  it('explains a region version conflict, and falls back for an opaque failure', () => {
    const conflict = new AdminApiError({ message: 'conflict', status: 409 }, { code: 'WIDGETS_AREA_CONFLICT' });
    expect(resolveWidgetRegionSaveError({ error: conflict })).toBe('This region changed since you loaded it, refresh and try again.');
    expect(resolveWidgetRegionSaveError({ error: 'opaque' }, { t: key => `fr:${key}` })).toBe('fr:save failed');
  });

  it('returns an unknown key untouched and interpolates only supplied variables', () => {
    expect(widgetsEnglish('No such message')).toBe('No such message');
    expect(widgetsEnglish('Hello {name}', { name: 'Ada' })).toBe('Hello Ada');
  });

  it('registers the module with its ports and editor routes', () => {
    expect(widgetsApiToken).toEqual({ id: 'admin.widgets.api', version: 1, cardinality: 'one' });
    expect(widgetsModule.optional).toEqual({ widgetsEvents: widgetsEventsToken, widgetsNavigation: widgetsNavigationToken });
    expect(widgetsModule.pages.editor.path).toBe('/widgets/:widgetId');
    expect(widgetsModule.pages.region).toMatchObject({ path: '/widgets/regions/:regionKey', agentReachable: true });
  });
});

it("keeps the latest regions after an old lookup fails and aborts pending loads on disposal", async () => {
  const memory = createMemoryWidgetsApi({ regions: [{ workspaceId: "w", regionKey: "footer", areaEntryId: "area-2", updatedAt: "now", placementCount: 3 }] });
  let rejectOld!: (error: Error) => void;
  const old = new Promise<never>((_resolve, reject) => { rejectOld = reject; });
  let done!: (value: { regions: [] }) => void;
  const pending = new Promise<{ regions: [] }>(resolve => { done = resolve; });
  const listWidgetRegions = vi.fn<typeof memory.listWidgetRegions>().mockReturnValueOnce(old)
    .mockImplementationOnce(memory.listWidgetRegions).mockReturnValueOnce(pending);
  const controller = createWidgetRegionsController({ api: { ...memory, listWidgetRegions } });
  const first = controller.load();
  await controller.load();
  expect(controller.getSnapshot().regions?.map(({ regionKey }) => regionKey)).toEqual(["footer"]);
  rejectOld(new Error("Old connection failed"));
  await first;
  expect(controller.getSnapshot().error).toBeNull();
  const last = controller.load();
  const signal = listWidgetRegions.mock.calls[2]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  controller.dispose();
  expect(signal?.aborted).toBe(true);
  done({ regions: [] });
  await last;
  expect(controller.getSnapshot().regions?.map(({ regionKey }) => regionKey)).toEqual(["footer"]);
});

it("writes a trimmed region key to the in-memory service, clears it and navigates to the bound region", async () => {
  const api = createMemoryWidgetsApi({});
  const navigate = vi.fn();
  const controller = createWidgetRegionsController({ api }, { navigate });
  controller.setNewRegionKey({ value: "  footer-widgets  " });
  await controller.bind();
  const { regions } = await api.listWidgetRegions({});
  expect(regions.map(({ regionKey, placementCount }) => ({ regionKey, placementCount }))).toEqual([{ regionKey: "footer-widgets", placementCount: 0 }]);
  expect(controller.getSnapshot()).toMatchObject({ error: null, newRegionKey: "", binding: false });
  expect(navigate).toHaveBeenCalledExactlyOnceWith("/widgets/regions/footer-widgets");
});

it('preserves a newer region draft and skips stale navigation', async () => {
  const navigate = vi.fn();
  const controller = createWidgetRegionsController({ api: createMemoryWidgetsApi() }, { navigate });
  controller.setNewRegionKey({ value: 'footer' });
  const first = controller.bind();
  controller.setNewRegionKey({ value: 'header' });
  await first;
  expect(controller.getSnapshot()).toMatchObject({ newRegionKey: 'header', binding: false });
  expect(navigate).not.toHaveBeenCalled();
  const second = controller.bind();
  controller.dispose();
  await second;
  expect(navigate).not.toHaveBeenCalled();
});

it('submits only one binding while pending and encodes the editor segment once', async () => {
  const api = createMemoryWidgetsApi();
  const bind = vi.spyOn(api, 'bindWidgetRegion');
  const navigate = vi.fn();
  const controller = createWidgetRegionsController({ api }, { navigate });
  controller.setNewRegionKey({ value: 'foo/bar #1' });
  await Promise.all([controller.bind(), controller.bind()]);
  expect(bind).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenCalledExactlyOnceWith('/widgets/regions/foo%2Fbar%20%231');
  expect(controller.getSnapshot().error).toBeNull();
});

describe('optional reusable blocks', () => {
  it('leaves both adapters unchanged unless the host opts in', () => {
    const { transport } = recordingTransport();
    for (const api of [createHttpWidgetsApi({ transport, basePath: '/ws' }), createMemoryWidgetsApi()]) {
      expect(api).not.toHaveProperty('createBlock');
      expect(api).not.toHaveProperty('separateBlock');
    }
  });

  it('posts the selected HTML and each distinct placement shape through the workspace transport', async () => {
    const { transport, calls } = recordingTransport();
    const api = createHttpWidgetsApi({ transport, basePath: '/workspaces/studio/' }, { reusableBlocks: true });
    const body = { title: 'Hours', html: '<p>Open daily</p>' };
    const richText = { hostEntryId: 'about', baseVersion: 7, placementId: 'hero' };
    const html = { hostEntryId: 'home', baseVersion: 9, occurrence: 0 };
    await api.createBlock!(body);
    await api.separateBlock!({ id: 'a/b', ...richText });
    await api.separateBlock!({ id: 'a/b', ...html });
    expect(calls).toEqual([
      { path: '/workspaces/studio/widgets/blocks', method: 'POST', body },
      { path: '/workspaces/studio/widgets/a%2Fb/separate', method: 'POST', body: richText },
      { path: '/workspaces/studio/widgets/a%2Fb/separate', method: 'POST', body: html },
    ]);
  });

  it('creates a media instance and refuses trash until the last use is separated', async () => {
    const source = { kind: 'embed', sourceEntryId: 'home', fieldPath: 'body', baseVersion: 6 };
    const references = [{ ...source, placementId: 'top' }, { ...source, placementId: 'bottom' }];
    const api = createMemoryWidgetsApi({ whereUsed: { 'fake-1': { count: 2, references } } }, { reusableBlocks: true });
    const { instance } = await api.createBlock!({ title: 'Hours', html: '<p>Daily</p>' });
    const { id } = instance;
    expect(instance).toEqual({ id, widgetType: 'media', version: 1, config: { mode: 'html', html: '<p>Daily</p>' } });
    expect((await api.getWidget({ id })).widget.slug).toMatch(/^reusable-block-/);
    await expect(api.trashWidget({ id })).rejects.toMatchObject({ status: 409 });
    const target = { id, hostEntryId: 'home', baseVersion: 6 };
    await api.separateBlock!({ ...target, placementId: 'top' });
    await expect(api.separateBlock!({ ...target, placementId: 'bottom' })).rejects.toMatchObject({ status: 409 });
    expect((await api.getWidget({ id })).whereUsed).toEqual({ count: 1, references: [{ ...source, placementId: 'bottom', baseVersion: 7 }] });
    await api.separateBlock!({ ...target, placementId: 'bottom', baseVersion: 7 });
    await expect(api.trashWidget({ id })).resolves.toEqual({ ok: true, version: 2 });
  });
});
