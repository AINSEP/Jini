/**
 * @file Public Settings contracts shared by the app-facing boundary, the native view and the
 * synthetic fixtures.
 *
 * Jini's own settings ledger owns definitions, inheritance and revisions. This module only adds
 * the app-facing policy around it (app allowlist, kill switch, host mapping and member scoping);
 * it deliberately has no resolver or ledger of its own.
 */
import type { JsonValue, UUID } from '@jini-ai/core/primitives';
import type { SettingScope, ValueState } from '@jini-ai/core/settings';

/**
 * The deployment partition of a record.
 *
 * `preview` is the synthetic fixture's own partition; a preview fake refuses `test` and `live`
 * scopes so it can never be pointed at a host's real data.
 */
export type SettingsEnvironment = 'test' | 'live' | 'preview';

/**
 * The fixed caller partition of one settings client: app, environment, Jini workspace and actor.
 *
 * A client can never widen it per call. The workspace comes from the host mapping; a client whose
 * workspace disagrees with that mapping is refused rather than silently reading another tenant.
 */
export interface SettingsScope {
  readonly appId: string;
  readonly environment: SettingsEnvironment;
  readonly workspaceId: UUID;
  readonly actorId: UUID;
}

/** Where a host maps one app and environment: the Jini workspace and the settings namespace. */
export interface SettingsHostBinding {
  readonly workspaceId: UUID;
  readonly namespace: string;
}

/** The authoritative, never-cached stop switch for one app and environment. */
export interface SettingsKillSwitch {
  /** `false` refuses every read and write, cached authorization included. */
  isOpen(required: { appId: string; environment: SettingsEnvironment }): boolean;
}

/** The host policy applied before the canonical settings ledger is consulted. */
export interface SettingsAppPolicy {
  /** Apps this host serves. Another app is refused even when the ledger could resolve it. */
  isAppAllowed(required: { appId: string }): boolean;
  readonly killSwitch: SettingsKillSwitch;
  /** The workspace and namespace an app+environment owns, or `null` when unconfigured. */
  resolveHost(required: { appId: string; environment: SettingsEnvironment }): SettingsHostBinding | null;
  /**
   * A monotonic revision of every answer above for one app+environment. It must increase
   * whenever that partition's kill switch or host mapping changes - including a change later
   * reverted - so work that captured an older revision is refused instead of resumed against a
   * host policy it never saw.
   */
  generation(required: { appId: string; environment: SettingsEnvironment }): number;
}

/** Permission names a host authorizes for reads. Writes derive theirs from the canonical rule. */
export interface SettingsReadPermissions {
  readonly read: string;
  readonly readOtherMember: string;
}

/**
 * One read of the addressed value layer: the exact row a compare-and-set write compares.
 *
 * `revisionSeq` is that row's ledger revision (0 when nothing is stored), never the definition
 * version. A `cleared` row keeps its revision even though the resolver treats it as absent.
 */
export interface SettingsLayerSnapshot {
  readonly scope: SettingScope;
  readonly workspaceId: UUID | null;
  readonly memberId: UUID | null;
  readonly state: ValueState | null;
  readonly value: JsonValue | null;
  readonly revisionSeq: number;
}

/** A read of one key. `memberId` addresses a user layer; it defaults to the actor. */
export interface SettingsReadRequest {
  readonly key: string;
  readonly memberId?: UUID;
}

/** A read of one addressed layer, used to snapshot the revision a write must expect. */
export interface SettingsLayerRequest extends SettingsReadRequest {
  readonly scope: SettingScope;
}

/** A write of one value into one layer. */
export interface SettingsSetRequest extends SettingsLayerRequest {
  readonly value: JsonValue;
}

/** Required on every app-facing write: the addressed layer's seq the caller last read. */
export interface SettingsWriteOptions {
  readonly expectedRevisionSeq: number;
}

/** One page request of the scoped settings change feed. */
export interface SettingsFeedRequest {
  readonly cursor?: string;
  readonly limit?: number;
}

/** One page of visible change namespaces plus the partition-bound cursor to resume from. */
export interface SettingsFeedPage {
  readonly namespaces: readonly string[];
  readonly cursor: string;
  readonly nextSeq: number;
  readonly hasMore: boolean;
}
