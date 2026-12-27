import type { ObjectStore } from '@jini-ai/core/object-store';
import { OfficeError } from '../core/errors.js';
import { bindSqliteArtifacts, type SqliteOfficeRows } from './sql/artifacts.js';
import { bindSqliteBlobs, migrateBlobs } from './sql/blobs.js';
import { bindSqliteUnitOfWork, migrate, officeIo, type OfficeSqliteKernel } from './sql/rows.js';
import type { SourceWritebackPort } from '../storage.js';

export type { OfficeSqliteKernel, SqliteUnitOfWork } from './sql/rows.js';

export async function createSqliteUnitOfWork<Rows>(kernel: OfficeSqliteKernel) {
  // This schema uses SQLite's STRICT tables and owns its write boundary.
  if (kernel.dialect !== 'sqlite') {
    throw new OfficeError('missing-capability', 'Office storage requires a SQLite kernel.');
  }
  await officeIo('SQLite schema initialization', () => migrate(kernel));
  return bindSqliteUnitOfWork<Rows>(kernel);
}

export async function createSqliteOffice<Content = string>({
  kernel, objects,
}: { kernel: OfficeSqliteKernel; objects: ObjectStore }) {
  const unitOfWork = await createSqliteUnitOfWork<SqliteOfficeRows<Content>>(kernel);
  await officeIo('blob schema initialization', () => migrateBlobs(kernel));
  const blobStorage = bindSqliteBlobs(kernel, objects);
  const sources = unitOfWork.store('source');
  const sourceWriteback: SourceWritebackPort<Content> = {
    writeback: ({ ref, expectedRevision, content }) =>
      sources.transact(tx => tx.compareAndSwap(ref, expectedRevision, content)),
  };

  return {
    unitOfWork, sources, sourceWriteback,
    artifacts: bindSqliteArtifacts(unitOfWork, blobStorage),
    blobs: blobStorage.blobs,
    flushCleanup: blobStorage.flushCleanup,
  };
}

export { pruneSqliteOfficeHistory, type HistoryRetentionApprovalRequest } from './sql/history-retention.js';
