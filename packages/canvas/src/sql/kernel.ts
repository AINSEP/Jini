import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import type { Kysely } from 'kysely';

/** Structural slice of the host's database kernel, independent of the driver's package. */
export type CanvasSqlKernel<DB> = StorageKernel<Kysely<DB>, DB>;
