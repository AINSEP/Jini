import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createPublicMediaHandlers } from '../media-rendition.js';
import { createPublicMediaRouteBinding, type PublicMediaBindingDeps } from '../media-serving-binding.js';

vi.mock('../media-rendition.js', () => ({ createPublicMediaHandlers: vi.fn() }));

function fixture(_required: Record<string, never> = {}, _optional = {}) {
  const getCache = vi.fn(() => new Map());
  const deps = { workspaceId: 'w', postRepo: { list: vi.fn(async () => []) }, entryRepo: undefined,
    mediaAccessEvidence: { getCache }, clock: { nowMs: () => 42 },
    assetBlobRepo: {}, assetRenditionRepo: {}, transformDefinitionRepo: {}, blobStore: {}, mediaRepo: {},
  } as unknown as PublicMediaBindingDeps;
  createPublicMediaRouteBinding({ deps, createHash, parseRangeHeader: () => ({ kind: 'none' }),
    errors: { ImageSourceCorruptError: Error, ImageTransformUnavailableError: Error },
    createMemberAccessResolver: () => ({ resolveContext: async () => ({}), decide: () => ({ allowed: true }) }),
    readSessionToken: () => undefined, nowIso: () => 'now', resolvePostMemberAccess: ({ raw }) => ({ visibility: raw ?? 'public' }),
    writer: { status: vi.fn(), set: vi.fn(), json: vi.fn(), end: vi.fn(), send: vi.fn() },
    sendMediaOriginalTrashed: vi.fn(), writeMediaOriginalReply: vi.fn(),
  });
  const ports = vi.mocked(createPublicMediaHandlers).mock.lastCall![0];
  return { deps, ports, getCache };
}

it('retains live repository and evidence identities after host adapters change', async () => {
  const { deps, ports, getCache } = fixture();
  expect(getCache).not.toHaveBeenCalled();
  expect(ports.accessDeps.readWidgetRows).toBeUndefined();
  const postRepo = { list: vi.fn(async () => []) };
  const entryRepo = { listByWorkspace: vi.fn(async () => []) };
  const blobRepo = {} as PublicMediaBindingDeps['assetBlobRepo'];
  deps.postRepo = postRepo; deps.entryRepo = entryRepo; deps.assetBlobRepo = blobRepo;
  expect(ports.deps.rendition.blobRepo).toBe(blobRepo);
  expect(ports.deps.original).toBe(deps);
  expect(ports.accessDeps.cache).toBe(getCache.mock.results[0]!.value);
  expect(getCache).toHaveBeenCalledWith({ postRepo, entryRepo });
  await ports.accessDeps.readEntries({ workspaceId: 'w' });
  await ports.accessDeps.readWidgetRows!({ workspaceId: 'w' });
  expect(postRepo.list).toHaveBeenCalledWith({ workspaceId: 'w' });
  expect(entryRepo.listByWorkspace).toHaveBeenCalledWith({ workspaceId: 'w' }, { type: 'widget' });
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
