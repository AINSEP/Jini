/**
 * @module artifacts/store
 * ArtifactStore owns feature-level create/get/list persistence outside the kernel token set;
 * see tokens.ts. Core supplies pure DI/registries rather than stateful storage.
 * Product workspace/file-tree writers and HTTP upload request shapes belong to host adapters.
 * ManifestInferrer in manifest.ts owns the host's file-kind inference seam.
 */
import {
  emptyArtifactManifestTaxonomy,
  noopManifestInferrer,
  validateArtifactManifestInput,
  type ArtifactManifest,
  type ArtifactManifestTaxonomy,
  type ManifestInferrer,
  type ValidateManifestOptions,
} from './manifest.js';

export class ArtifactManifestRequiredError extends Error {
  readonly code = 'ARTIFACT_MANIFEST_REQUIRED' as const;

  constructor({ name }: { name: string }) {
    super(`artifactManifest is required for ${name}; no safe default manifest can be inferred`);
    this.name = 'ArtifactManifestRequiredError';
  }
}

export class ArtifactManifestInvalidError extends Error {
  readonly code = 'ARTIFACT_MANIFEST_INVALID' as const;

  constructor({ message }: { message: string }) {
    super(`invalid artifactManifest: ${message}`);
    this.name = 'ArtifactManifestInvalidError';
  }
}

export interface CreateArtifactInput {
  readonly name: string;
  readonly content: string;
  readonly encoding?: 'utf8' | 'base64';
  /** Explicit manifest fields, or `undefined` to fall back to the store's {@link ManifestInferrer}.
   *  `null` also requests inference. Only `null` and `undefined` request inference. Other falsy values fail manifest validation. */
  readonly artifactManifest?: unknown;
}

export interface ArtifactRecord {
  readonly name: string;
  readonly content: Uint8Array;
  readonly manifest: ArtifactManifest;
}

/**
 * A replayable, ordered artifact-manifest resolver: given a create request,
 * either the caller-supplied manifest (validated against `taxonomy`) or the
 * result of `inferManifest({ entry: name })` (also validated) becomes the record's
 * manifest. Throws {@link ArtifactManifestRequiredError} when neither
 * source produces one, {@link ArtifactManifestInvalidError} when the
 * resolved manifest fails validation.
 */
export function resolveArtifactManifest(
  { input, taxonomy, inferManifest }: {
    input: CreateArtifactInput; taxonomy: ArtifactManifestTaxonomy; inferManifest: ManifestInferrer;
  },
  optional: ValidateManifestOptions = {},
): ArtifactManifest {
  const manifest = input.artifactManifest !== undefined && input.artifactManifest !== null
    ? input.artifactManifest
    : inferManifest({ entry: input.name });
  if (manifest != null) {
    const validated = validateArtifactManifestInput({ manifest, entry: input.name, taxonomy }, optional);
    if (!validated.ok) {
      throw new ArtifactManifestInvalidError({ message: validated.error });
    }
    // `manifest != null` above and `validateArtifactManifestInput` only
    // returns `{ ok: true, value: null }` when its own `manifest` param is
    // `== null` — so `validated.value` is non-null here.
    return validated.value!;
  }
  throw new ArtifactManifestRequiredError({ name: input.name });
}

/**
 * A store of named artifacts with validated manifests. Kernel port —
 * `@jini-ai/daemon` ships `createInMemoryArtifactStore` as the reference
 * implementation; a durable adapter (a SQLite store beside `@jini-ai/chat/store/sqlite`) can implement the same
 * interface against real persistence.
 */
export interface ArtifactStore {
  /**
   * Creates or overwrites the artifact named `input.name`, resolving its
   * manifest per {@link resolveArtifactManifest}.
   * @throws {ArtifactManifestRequiredError} No manifest supplied and the inferrer produced none.
   * @throws {ArtifactManifestInvalidError} The resolved manifest failed taxonomy validation.
   */
  create(input: CreateArtifactInput): Promise<ArtifactRecord>;
  /** Returns the named artifact, or `null` if it doesn't exist. */
  get(required: { name: string }): Promise<ArtifactRecord | null>;
  /** Returns every stored artifact, most-recently-updated first. */
  list(): Promise<ArtifactRecord[]>;
}

/** A decoder port lets hosts keep their own byte representation and encoding policy. */
export interface ArtifactContentCodecPort {
  decode(required: { content: string }, optional?: { encoding?: 'utf8' | 'base64' }): Uint8Array;
}

const defaultContentCodec: ArtifactContentCodecPort = {
  decode({ content }, { encoding = 'utf8' } = {}) {
    // Retain native Node bytes there; browser/edge hosts need no Buffer polyfill.
    if (typeof Buffer !== 'undefined') return Buffer.from(content, encoding);
    if (encoding === 'utf8') return new TextEncoder().encode(content);
    const binary = atob(content);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  },
};

export interface InMemoryArtifactStoreOptions {
  readonly contentCodec?: ArtifactContentCodecPort;
  /** Maximum number of distinct names retained. Defaults to 1024. */
  readonly maxRecords?: number;
  /** Combined decoded content bytes and serialized manifest size. Defaults to 64 MiB. */
  readonly maxBytes?: number;
  readonly now?: () => string;
  readonly taxonomy?: ArtifactManifestTaxonomy;
  readonly inferManifest?: ManifestInferrer;
}

/**
 * Reference `ArtifactStore` implementation: an in-memory `Map` keyed by
 * artifact name. No durable persistence — matching this task's scope (a
 * real persistent adapter is a future storage task's concern, mirroring
 * `event-log.ts`'s own in-memory-only reference implementation). Writes exceeding
 * capacity reject without changing existing records.
 */
export function createInMemoryArtifactStore(_required: Record<string, never>, options: InMemoryArtifactStoreOptions = {}): ArtifactStore {
  const taxonomy = options.taxonomy ?? emptyArtifactManifestTaxonomy;
  const inferManifest = options.inferManifest ?? noopManifestInferrer;
  const { maxRecords = 1024, maxBytes = 64 * 1024 * 1024 } = options;
  for (const limit of [maxRecords, maxBytes]) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Artifact store limits must be positive integers');
  }
  const records = new Map<string, { record: ArtifactRecord; size: number }>();
  const encoder = new TextEncoder();
  let retainedBytes = 0;
  const contentCodec = options.contentCodec ?? defaultContentCodec;

  return {
    async create(input: CreateArtifactInput): Promise<ArtifactRecord> {
      const previous = records.get(input.name);
      if (!previous && records.size >= maxRecords) throw new RangeError('Artifact store record limit exceeded');
      const manifest = resolveArtifactManifest({ input, taxonomy, inferManifest }, options);
      const content = contentCodec.decode({ content: input.content }, { encoding: input.encoding ?? 'utf8' });
      const record: ArtifactRecord = { name: input.name, content, manifest };
      const size = content.byteLength + encoder.encode(JSON.stringify(manifest)).byteLength;
      const nextBytes = retainedBytes - (previous?.size ?? 0) + size;
      if (nextBytes > maxBytes) throw new RangeError('Artifact store byte limit exceeded');
      records.delete(input.name);
      records.set(input.name, { record, size });
      retainedBytes = nextBytes;
      return record;
    },

    async get({ name }: { name: string }): Promise<ArtifactRecord | null> {
      return records.get(name)?.record ?? null;
    },

    async list(): Promise<ArtifactRecord[]> {
      // Stable sorting preserves newest-write order when timestamps tie.
      return Array.from(records.values(), ({ record }) => record).reverse().sort(
        (a, b) => b.manifest.updatedAt.localeCompare(a.manifest.updatedAt),
      );
    },
  };
}
