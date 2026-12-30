import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { FetchQueryProvider } from '@jini-ai/ui/fetch-query';
import { act, cleanup, renderHook, waitFor } from '../../../__tests__/fetch-query-support.js';
import { publishContentRefresh, resetContentRefreshBus } from '../../lib/content-refresh-bus.js';
import { createMemoryFormsApi } from '../../../forms/adapters/memory.js';
import { useFormsList } from '../../../forms/react/hooks/use-forms-list.hooks.js';
import { useFormSubmissions } from '../../../forms/react/hooks/use-form-submissions.hooks.js';
import { createMemoryRedirectsApi } from '../../../redirects/adapters/memory.js';
import { useRedirects } from '../../../redirects/react/hooks/use-redirects.hooks.js';
import { memoryCommentsApi } from '../../../comments/__tests__/fakes/comment-repo.js';
import { useCommentQueue } from '../../../comments/react/hooks/use-comment-queue.hooks.js';
import { createMemoryWidgetsApi } from '../../../widgets/adapters/memory.js';
import { useWidgetsLibrary } from '../../../widgets/react/hooks/use-widgets-library.hooks.js';
import { useWidgetRegions } from '../../../widgets/react/hooks/use-widget-regions.hooks.js';
import { createMemoryMediaApi } from '../../../media/adapters/memory.js';
import { MediaPortsContext } from '../../../media/react/hooks/MediaPorts.hooks.js';
import { useMediaPage, type MediaPageProps } from '../../../media/react/hooks/MediaPage.hooks.js';
import { useLibraryTab } from '../../../media/react/hooks/LibraryTab.hooks.js';
import { realEmbedPolicy } from '../../../media/__tests__/fakes/embed-policy.js';

/** A change reaches a screen once, whether it arrives through the host's events port or, when the
 *  host passes none, through the shell's content refresh bus. */

afterEach(() => { cleanup(); resetContentRefreshBus(); });

const listeners = new Set<() => void>();
const listen = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const events = { subscribe: ({ onRefresh }: { onRefresh: () => void }) => listen(onRefresh) };
type Port = typeof events | undefined;

interface Reads { mock: { calls: unknown[] } }
interface Screen { name: string; mount: (port: Port) => Reads }

function query({ children }: { children: ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}
function media(port: Port, use: () => unknown): Reads {
  const api = createMemoryMediaApi({ assets: [] });
  const read = vi.spyOn(api, 'list');
  renderHook(use, { wrapper: ({ children }: { children: ReactNode }) => query({ children:
    <MediaPortsContext.Provider value={{ embedPolicy: realEmbedPolicy, mediaApi: api, ...(port ? { mediaEvents: port } : {}) }}>{children}</MediaPortsContext.Provider> }) });
  return read;
}
const withEvents = <T,>(port: T | undefined) => (port ? { events: port } : {});
const t = (key: string) => key;

const screens: Screen[] = [
  { name: 'forms list', mount: (port) => {
    const api = createMemoryFormsApi({}, {});
    const read = vi.spyOn(api, 'listFormDefinitions');
    renderHook(() => useFormsList({ port: api, trash: api.trash, t, ...withEvents(port) }), { wrapper: query });
    return read;
  } },
  { name: 'form submissions', mount: (port) => {
    const api = createMemoryFormsApi({}, {});
    const read = vi.spyOn(api, 'listFormSubmissions').mockResolvedValue({ items: [], nextCursor: null });
    renderHook(() => useFormSubmissions({ formId: 'f1', port: api, ...withEvents(port) }), { wrapper: query });
    return read;
  } },
  { name: 'redirects', mount: (port) => {
    const api = createMemoryRedirectsApi({}, {});
    const read = vi.spyOn(api, 'listRedirects');
    renderHook(() => useRedirects({ api }, withEvents(port && { subscribe: listen })), { wrapper: query });
    return read;
  } },
  { name: 'comment queue', mount: (port) => {
    const api = memoryCommentsApi({});
    const read = vi.spyOn(api, 'listCommentsQueue');
    const scope = { workspaceId: 'w', principalId: 'p' };
    renderHook(() => useCommentQueue({ api, scope, permissions: [] }, { t, ...withEvents(port) }), { wrapper: query });
    return read;
  } },
  { name: 'widgets library', mount: (port) => {
    const api = createMemoryWidgetsApi({});
    const read = vi.spyOn(api, 'listWidgets');
    renderHook(() => useWidgetsLibrary({ api }, withEvents(port)), { wrapper: query });
    return read;
  } },
  { name: 'widget regions', mount: (port) => {
    const api = createMemoryWidgetsApi({});
    const read = vi.spyOn(api, 'listWidgetRegions');
    renderHook(() => useWidgetRegions({ api }, withEvents(port)), { wrapper: query });
    return read;
  } },
  { name: 'media page', mount: (port) => media(port, () => useMediaPage({ description: { visible: true, grants: [], tabs: [] } } as unknown as MediaPageProps)) },
  { name: 'media library tab', mount: (port) => media(port, () => useLibraryTab({ params: {}, permissions: [] })) },
];

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

describe.each(screens)('$name', ({ mount }) => {
  it.each([['with', events], ['without', undefined]] as const)('reads once per change %s a host events port', async (_label, port) => {
    listeners.clear();
    const read = mount(port);
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(0));
    await settle();
    const before = read.mock.calls.length;

    // One change: a host with a port hears it there, and the shell bus announces it a moment later.
    await act(async () => { for (const notify of listeners) notify(); });
    await settle();
    await act(async () => { publishContentRefresh(); });
    await settle();
    expect(read.mock.calls.length - before).toBe(1);
  });
});
