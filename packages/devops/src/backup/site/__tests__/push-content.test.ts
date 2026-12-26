import { createHash } from "node:crypto";
import { planRepositoryMedia } from "../repository-media.js";
import { expect, it, vi } from 'vitest';
import type { PlannedDiskFile, SiteBackupSources } from '../sources.js';
import { commitBackupPlan, initialPushProgress, uploadBackupPlan } from '../push-content.js';

const file: PlannedDiskFile = { path: 'themes/page.html', absPath: '/reviewed/page.html', root: '/reviewed', bytes: 4, mtimeMs: 1, identity: 'identity', nlink: 1, scope: 'themes' };

it('stale deferred input never builds a manifest', async () => {
  const plan = { files: [file], database: { bytes: new Uint8Array([1]) }, totalBytes: 5 };
  const buildManifest = vi.fn();
  const uploadBlob = vi.fn(async () => ({ ok: true as const, blobSha: 'blob' }));
  const result = await uploadBackupPlan({ plan, uploadBlob, signal: new AbortController().signal, progress: initialPushProgress({ plan }),
    databasePath: 'database/snapshot.db', readPlannedFile: async () => ({ ok: false, message: 'changed since review' }),
    buildManifest, cancelled: { ok: false, code: 'CANCELLED', message: 'stopped' },
  }, { concurrency: 1 });
  expect(result).toEqual({ ok: false, code: 'PLAN_STALE', message: 'changed since review' });
  expect(buildManifest).not.toHaveBeenCalled();
  expect(uploadBlob).toHaveBeenCalledTimes(1);
  expect(uploadBlob).toHaveBeenCalledWith({ path: 'database/snapshot.db', content: plan.database.bytes });
});

it('database is first and manifest is last', async () => {
  const plan = { files: [file], database: { bytes: new Uint8Array([1]) }, totalBytes: 5 };
  const order: string[] = [];
  const result = await uploadBackupPlan({ plan, signal: new AbortController().signal, progress: initialPushProgress({ plan }),
    databasePath: 'database/snapshot.db', readPlannedFile: async ({ file: input }) => { expect(input).toBe(file); order.push('read-disk'); return { ok: true, bytes: new Uint8Array([2]) }; },
    uploadBlob: async ({ path }) => { order.push(path); return { ok: true, blobSha: path }; },
    buildManifest: ({ entries }) => { expect(entries.map(entry => entry.path)).toEqual(['database/snapshot.db', file.path]); order.push('build-manifest'); return { path: 'manifest.json', content: new Uint8Array([3]) }; },
    cancelled: { ok: false, code: 'CANCELLED', message: 'stopped' },
  }, { concurrency: 1 });
  expect(order).toEqual(['database/snapshot.db', 'read-disk', file.path, 'build-manifest', 'manifest.json']);
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.entries.map(entry => entry.path)).toEqual(['database/snapshot.db', file.path, 'manifest.json']);
});

it('a plan without a database snapshot counts and uploads only its disk files', async () => {
  const plan = { files: [file], database: null, totalBytes: 4 };
  expect(initialPushProgress({ plan })).toEqual({ filesDone: 0, filesTotal: 1, bytesDone: 0, bytesTotal: 4 });
  const uploaded: string[] = [];
  const result = await uploadBackupPlan({ plan, signal: new AbortController().signal, progress: initialPushProgress({ plan }),
    databasePath: 'database/snapshot.db', readPlannedFile: async () => ({ ok: true, bytes: new Uint8Array([2]) }),
    uploadBlob: async ({ path }) => { uploaded.push(path); return { ok: true, blobSha: path }; },
    buildManifest: ({ entries }) => { expect(entries.map(entry => entry.path)).toEqual([file.path]); return { path: 'manifest.json', content: new Uint8Array([3]) }; },
    cancelled: { ok: false, code: 'CANCELLED', message: 'stopped' },
  }, { concurrency: 1 });
  expect(uploaded).toEqual([file.path, 'manifest.json']);
  expect(result.ok).toBe(true);
});

it('commit uses the reviewed parent and base tree', async () => {
  const commitBackupTree = vi.fn().mockResolvedValue({ ok: true, commitSha: 'commit', commitUrl: 'https://repo/commit' });
  const target = { baseUrl: 'https://repo', authorization: 'secret', owner: 'owner', repo: 'repo' };
  const plan = { owner: 'owner', repo: 'repo', folder: 'backup', commitMessage: 'Reviewed backup',
    repository: { branch: 'main', parentCommitSha: 'reviewed-parent', baseTreeSha: 'reviewed-tree', htmlUrl: 'https://repo', folderExists: true } };
  const entries = [{ path: 'file', bytes: 7, text: 'content', sha256: 'hash' }];
  const result = await commitBackupPlan({ provider: { commitBackupTree }, target, plan, entries });
  expect(commitBackupTree).toHaveBeenCalledWith({ ...target, branch: 'main', folder: 'backup', commitMessage: 'Reviewed backup',
    parentCommitSha: 'reviewed-parent', baseTreeSha: 'reviewed-tree', htmlUrl: 'https://repo', entries });
  expect(result).toEqual({ ok: true, result: { pushed: true, commitSha: 'commit', commitUrl: 'https://repo/commit',
    repository: 'owner/repo', branch: 'main', folder: 'backup', credentialWarnings: [], filesWritten: 1, totalBytes: 7 } });
});

it('propagates a non-force commit refusal without presenting it as a successful push', async () => {
  const target = { baseUrl: 'https://repo.example', authorization: 'fixture', owner: 'owner', repo: 'repo' };
  const plan = {
    owner: 'owner', repo: 'repo', folder: 'backup', commitMessage: 'Backup',
    repository: { branch: 'release', parentCommitSha: 'reviewed', baseTreeSha: 'tree', htmlUrl: 'https://repo.example/owner/repo', folderExists: false },
  };
  const refusal = { ok: false as const, code: 'diverged' as const, message: 'Ref changed before commit', logDetail: 'fixture diagnostic' };
  const commitBackupTree = vi.fn<Parameters<typeof commitBackupPlan>[0]['provider']['commitBackupTree']>().mockResolvedValueOnce(refusal);
  const entries = [{ path: 'manifest.json', bytes: 8, text: 'manifest', sha256: 'hash' }];

  expect(await commitBackupPlan({ provider: { commitBackupTree }, target, plan, entries })).toEqual(refusal);
  expect(commitBackupTree.mock.calls).toEqual([[{ ...target, folder: 'backup', commitMessage: 'Backup', branch: 'release',
    parentCommitSha: 'reviewed', baseTreeSha: 'tree', htmlUrl: 'https://repo.example/owner/repo', entries }]]);
});

it("uploads media at its restored upload path and refuses changed object bytes", async () => {
  const bytes = Buffer.from([1, 2, 3]);
  const path = "uploads/media/image.png";
  const metadata = { storageKey: "media/image.png", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  const read = vi.fn().mockResolvedValueOnce(bytes).mockResolvedValueOnce(Buffer.from([3, 2, 1]));
  const sources = { mediaUploadsDir: null, repositoryMedia: { list: async () => [metadata], read } } as SiteBackupSources;
  const files = await planRepositoryMedia(sources);
  expect(files?.map(file => ({ path: file.path, bytes: file.bytes }))).toEqual([{ path, bytes: 3 }]);
  const plan = { files: files ?? [], database: null, totalBytes: 3 };
  const uploadBlob = vi.fn(async () => ({ ok: true as const, blobSha: "blob" }));
  const readPlannedFile = vi.fn();
  const buildManifest = vi.fn(() => ({ path: "backup.json", content: Buffer.from("{}") }));
  const push = () => uploadBackupPlan({
    plan, uploadBlob, signal: new AbortController().signal, progress: initialPushProgress({ plan }),
    databasePath: "database/content.db", readPlannedFile, buildManifest,
    cancelled: { ok: false, code: "CANCELLED", message: "stopped" },
  });

  expect((await push()).ok).toBe(true);
  expect(uploadBlob).toHaveBeenCalledWith({ path, content: bytes });
  expect(await push()).toMatchObject({ ok: false, code: "PLAN_STALE" });
  expect(buildManifest).toHaveBeenCalledTimes(1);
  expect(readPlannedFile).not.toHaveBeenCalled();
});
