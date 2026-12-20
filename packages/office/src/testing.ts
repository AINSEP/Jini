import { createMemoryArtifacts } from './memory/artifacts.js';
import type { OfficeFixtureRows } from './memory/artifacts.js';
import { createMemoryBlobStore, createMemoryFileDelivery } from './memory/files.js';
import { createMemoryUnitOfWork } from './memory/rows.js';
import type { RevisionedTransaction, SourceRef, SourceWritebackPort } from './storage.js';

export { createMemoryBlobStore, createMemoryFileDelivery } from './memory/files.js';
export type { MemoryFileDelivery } from './memory/files.js';
export { createMemoryUnitOfWork } from './memory/rows.js';
export type { MemoryUnitOfWork } from './memory/rows.js';

export function bindMemorySourceWriteback<Content>(
  tx: RevisionedTransaction<Content, SourceRef>,
): SourceWritebackPort<Content> {
  return {
    writeback: ({ ref, expectedRevision, content }) => tx.compareAndSwap(ref, expectedRevision, content),
  };
}

export function createMemoryOffice<Content = string>() {
  const unitOfWork = createMemoryUnitOfWork<OfficeFixtureRows<Content>>();
  const sources = unitOfWork.store('source');
  const sourceWriteback: SourceWritebackPort<Content> = {
    writeback: input => sources.transact(tx => bindMemorySourceWriteback(tx).writeback(input)),
  };
  return {
    unitOfWork,
    sources,
    sourceWriteback,
    artifacts: createMemoryArtifacts(unitOfWork),
    blobs: createMemoryBlobStore(),
    delivery: createMemoryFileDelivery(),
  };
}

export { testOfficeArtifactsConformance } from './conformance/artifacts.js';
export type { OfficeArtifactsConformanceFixture } from './conformance/artifacts.js';
export { testOfficeBlobStoreConformance } from './conformance/blobs.js';
export { testRevisionedStoreConformance } from './conformance/rows.js';
export type { RevisionedStoreConformanceFixture } from './conformance/rows.js';
export type { OfficeConformanceRunner } from './conformance/runner.js';
