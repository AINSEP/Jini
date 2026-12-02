import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createMediaAccessEvidence, type AssetReferenceIndex } from '../../../../media/site/access-evidence.js';
import { createPublicMediaHandlers } from '../media-rendition.js';
import { createPublicMediaRouteBinding, type PublicMediaBindingDeps } from '../media-serving-binding.js';

vi.mock('../media-rendition.js', () => ({ createPublicMediaHandlers: vi.fn() }));

function fixture(_required: Record<string, never> = {}, _optional = {}) {
  const evidence = createMediaAccessEvidence({});
  const getCache = vi.fn(evidence.getCache);
  let widgets: ReturnType<Parameters<typeof createPublicMediaRouteBinding>[0]['readWidgets']>;
  const readWidgets = vi.fn(() => widgets);
  const deps = { workspaceId: 'w', postRepo: { list: vi.fn(async () => []) },
    mediaAccessEvidence: { ...evidence, getCache }, clock: { nowMs: () => 42 },
    assetBlobRepo: {}, assetRenditionRepo: {}, transformDefinitionRepo: {}, blobStore: {}, mediaRepo: {},
  } as unknown as PublicMediaBindingDeps;
  createPublicMediaRouteBinding({ deps, readWidgets, createHash, parseRangeHeader: () => ({ kind: 'none' }),
    errors: { ImageSourceCorruptError: Error, ImageTransformUnavailableError: Error },
    createMemberAccessResolver: () => ({ resolveContext: async () => ({}), decide: () => ({ allowed: true }) }),
    readSessionToken: () => undefined, nowIso: () => 'now', resolvePostMemberAccess: ({ raw }) => ({ visibility: raw ?? 'public' }),
    writer: { status: vi.fn(), set: vi.fn(), json: vi.fn(), end: vi.fn(), send: vi.fn() },
    sendMediaOriginalTrashed: vi.fn(), writeMediaOriginalReply: vi.fn(),
  });
  const ports = vi.mocked(createPublicMediaHandlers).mock.lastCall![0];
  return { deps, ports, getCache, readWidgets, setWidgets: (value: typeof widgets) => { widgets = value; } };
}

it('retains live repository and evidence identities after host adapters change', async () => {
  const { deps, ports, getCache, readWidgets, setWidgets } = fixture();
  expect(getCache).not.toHaveBeenCalled();
  expect(readWidgets).not.toHaveBeenCalled();
  expect(ports.accessDeps.readWidgetRows).toBeUndefined();
  const postRepo = { list: vi.fn(async () => []) };
  const entryRepo = { scanSavedBlocks: vi.fn(async () => []) };
  const blobRepo = {} as PublicMediaBindingDeps['assetBlobRepo'];
  deps.postRepo = postRepo; setWidgets({ repository: entryRepo, read: entryRepo.scanSavedBlocks }); deps.assetBlobRepo = blobRepo;
  expect(ports.deps.rendition.blobRepo).toBe(blobRepo);
  expect(ports.deps.original).toBe(deps);
  expect(ports.accessDeps.cache).toBe(getCache.mock.results[0]!.value);
  expect(getCache).toHaveBeenCalledWith({ postRepo, entryRepo });
  await ports.accessDeps.readEntries({ workspaceId: 'w' });
  await ports.accessDeps.readWidgetRows!({ workspaceId: 'w' });
  expect(postRepo.list).toHaveBeenCalledWith({ workspaceId: 'w' });
  expect(entryRepo.scanSavedBlocks).toHaveBeenCalledWith({ workspaceId: 'w' });
});

it('uses the injected hash for identity-only and legacy byte evidence and delegates access policy', () => {
  const { ports } = fixture();
  const bytes = new Uint8Array([1, 2, 3]);
  expect(ports.deps.hash({ identity: 'source' })).toBe(createHash('sha256').update('source').digest('hex'));
  expect(ports.deps.hash({ identity: 'source', bytes })).toBe(createHash('sha256').update('source').update(bytes).digest('hex'));
  expect(ports.accessDeps.isGated({ entry: { memberAccessJson: 'members' } })).toBe(true);
  expect(ports.accessDeps.isGated({ entry: {} })).toBe(false);
  expect(ports.accessDeps.nowMs({})).toBe(42);
});

it('links injected widget write owners to evidence caches and refreshes the reader after replacement', async () => {
  const { deps, ports, setWidgets } = fixture();
  const first = { scan: vi.fn(async () => []) }; const second = { scan: vi.fn(async () => []) };
  setWidgets({ repository: first, read: first.scan });
  const cache = ports.accessDeps.cache;
  cache.set('w', { expiresAt: 100, value: Promise.resolve<AssetReferenceIndex>({ byAsset: new Map(), opaqueGated: new Set() }) });
  deps.mediaAccessEvidence.invalidate({ owner: first });
  expect(cache.size).toBe(0);
  setWidgets({ repository: second, read: second.scan });
  expect(ports.accessDeps.cache).toBe(cache);
  await ports.accessDeps.readWidgetRows!({ workspaceId: 'w' });
  expect(second.scan).toHaveBeenCalledWith({ workspaceId: 'w' }); expect(first.scan).not.toHaveBeenCalled();
  cache.set('w', { expiresAt: 100, value: Promise.resolve<AssetReferenceIndex>({ byAsset: new Map(), opaqueGated: new Set() }) });
  deps.mediaAccessEvidence.invalidate({ owner: second });
  expect(cache.size).toBe(0);
  setWidgets(undefined);
  expect(ports.accessDeps.readWidgetRows).toBeUndefined();
});
