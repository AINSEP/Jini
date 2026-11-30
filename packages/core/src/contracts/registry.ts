/**
 * Shared registry wire contracts and async backend ports. Validators remain in protocol.
 * These describe validated outputs: defaulted fields are required, optional fields accept
 * explicit undefined, and extensible records retain unknown keys, matching existing schemas.
 * Keep schema-output parity checks in protocol when changing either side of this boundary.
 */
export type RegistryBackendKind = 'github' | 'http' | 'local' | 'db';
export type RegistryTrust = 'official' | 'trusted' | 'restricted';

export type RegistryDist = {
  type?: 'github-release' | 'https-archive' | 'local-archive' | 'database' | undefined;
  archive?: string | undefined;
  integrity?: string | undefined;
  manifestDigest?: string | undefined;
} & { [key: string]: unknown };

export type RegistryPublisher = {
  id?: string | undefined;
  name?: string | undefined;
  github?: string | undefined;
  url?: string | undefined;
  verified?: boolean | undefined;
} & { [key: string]: unknown };

export type RegistryMetrics = {
  downloads?: number | undefined;
  installs?: number | undefined;
  stars?: number | undefined;
  updatedAt?: string | undefined;
  lastPublishedAt?: string | undefined;
} & { [key: string]: unknown };

export type RegistrySignature = {
  kind: 'github-oidc' | 'cosign' | 'minisign' | 'custom';
  issuer?: string | undefined;
  subject?: string | undefined;
  signature: string;
  certificate?: string | undefined;
  signedAt?: string | undefined;
} & { [key: string]: unknown };

export type RegistryVersion = {
  version: string;
  source?: string | undefined;
  ref?: string | undefined;
  dist?: RegistryDist | undefined;
  integrity?: string | undefined;
  manifestDigest?: string | undefined;
  deprecated?: boolean | string | undefined;
  yanked?: boolean | undefined;
  yankedAt?: string | undefined;
  yankReason?: string | undefined;
} & { [key: string]: unknown };

/** `name` is a stable `vendor/plugin-name` id — the registry's primary key shape. */
export type RegistryEntry = {
  name: string;
  version: string;
  source: string;
  ref?: string | undefined;
  title?: string | undefined;
  description?: string | undefined;
  tags?: string[] | undefined;
  capabilitiesSummary?: string[] | undefined;
  dist?: RegistryDist | undefined;
  versions?: RegistryVersion[] | undefined;
  distTags?: Record<string, string> | undefined;
  integrity?: string | undefined;
  manifestDigest?: string | undefined;
  publisher?: RegistryPublisher | undefined;
  homepage?: string | undefined;
  license?: string | undefined;
  deprecated?: boolean | string | undefined;
  yanked?: boolean | undefined;
  yankedAt?: string | undefined;
  yankReason?: string | undefined;
  metrics?: RegistryMetrics | undefined;
  signatures?: RegistrySignature[] | undefined;
} & { [key: string]: unknown };

/** One registry index envelope, with backend-specific extension fields retained. */
export type RegistryManifest = {
  specVersion: string;
  name: string;
  version: string;
  entries: RegistryEntry[];
} & { [key: string]: unknown };

export type RegistryListFilter = {
  query?: string | undefined;
  tags?: string[] | undefined;
  publisher?: string | undefined;
  includeYanked?: boolean | undefined;
} | undefined;

export type RegistrySearchQuery = {
  query: string;
  tags?: string[] | undefined;
  limit?: number | undefined;
  includeYanked?: boolean | undefined;
};

export type RegistrySearchResult = {
  entry: RegistryEntry;
  score: number;
  matched: string[];
};

export type ResolvedRegistryEntry = {
  backendId: string;
  backendKind: RegistryBackendKind;
  trust: RegistryTrust;
  /** Verification is evidence alongside configured trust; omitted wire values default to false. */
  verified: boolean;
  /** Present only when `verified` is true; protocol rejects inconsistent signer metadata. */
  verifiedIssuer?: string | undefined;
  verifiedSubject?: string | undefined;
  entry: RegistryEntry;
  version: RegistryVersion;
  source: string;
  ref?: string | undefined;
  integrity?: string | undefined;
  manifestDigest?: string | undefined;
};

export type RegistryPublishRequest = {
  entry: RegistryEntry;
  packagePath?: string | undefined;
  dryRun?: boolean | undefined;
  tag?: string | undefined;
  changelog?: string | undefined;
};

export type RegistryPublishOutcome = {
  ok: boolean;
  dryRun?: boolean | undefined;
  pullRequestUrl?: string | undefined;
  changedFiles: string[];
  warnings: string[];
};

export type RegistryDoctorIssue = {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  pluginName?: string | undefined;
};

export type RegistryDoctorReport = {
  ok: boolean;
  backendId: string;
  checkedAt: number;
  entriesChecked: number;
  issues: RegistryDoctorIssue[];
};

export type RegistryYankOutcome = {
  ok: boolean;
  dryRun?: boolean | undefined;
  name: string;
  version: string;
  reason: string;
  pullRequestUrl?: string | undefined;
  warnings: string[];
};

/** One concrete registry source (a GitHub-hosted index, an HTTP endpoint, a local dir, a DB). */
export interface RegistryBackend {
  readonly id: string;
  readonly kind: RegistryBackendKind;
  readonly trust: RegistryTrust;

  list(requiredArgs: Record<string, never>, optionalArgs?: NonNullable<RegistryListFilter>): Promise<RegistryEntry[]>;
  search(
    requiredArgs: Pick<RegistrySearchQuery, 'query'>,
    optionalArgs?: Omit<RegistrySearchQuery, 'query'>,
  ): Promise<RegistrySearchResult[]>;
  resolve(requiredArgs: { name: string }, optionalArgs?: { range?: string }): Promise<ResolvedRegistryEntry | null>;
  manifest(requiredArgs: { name: string; version: string }): Promise<RegistryEntry | null>;
  doctor(requiredArgs: Record<string, never>): Promise<RegistryDoctorReport>;

  publish?(
    requiredArgs: Pick<RegistryPublishRequest, 'entry'>,
    optionalArgs?: Omit<RegistryPublishRequest, 'entry'>,
  ): Promise<RegistryPublishOutcome>;
  yank?(requiredArgs: { name: string; version: string; reason: string }): Promise<RegistryYankOutcome>;
}

/** Constructs a `RegistryBackend` of a given kind from backend-specific config. */
export interface RegistryBackendFactory<TConfig = unknown> {
  readonly kind: RegistryBackendKind;
  create(requiredArgs: { config: TConfig }): RegistryBackend;
}
