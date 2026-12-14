/**
 * @file The injected fake host behind the synthetic fixture: app policy (allowlist, kill switch,
 * workspace/namespace mapping), a grant-tracking authorizer and a principal lookup.
 *
 * It models a host, not a production adapter. Every decision is switchable from the test so a
 * refusal can be observed without touching the canonical ledger.
 *
 * Switch, grants and revocations are partitioned by app and environment: closing one app's
 * switch or revoking one actor's grant there must leave another app's client untouched. Policy
 * mutations bump a monotonic generation so a change that is later reverted still invalidates
 * in-flight work.
 */
import type { SettingsPrincipalLookupPort } from '@jini-ai/core/settings';
import type {
  SettingsAppPolicy, SettingsAuthorizeFn, SettingsEnvironment, SettingsHostBinding, SettingsReadPermissions,
} from '../core/index.js';

/** Read permission names the fixture's host recognizes. */
export const SYNTHETIC_SETTINGS_PERMISSIONS: SettingsReadPermissions = Object.freeze({
  read: 'settings.read',
  readOtherMember: 'settings.user.read.other',
});

/** The permissions the synthetic actor holds before a test grants more. */
const DEFAULT_GRANTED: readonly string[] = [
  'settings.read',
  'settings.user.self.write',
  'settings.workspace.write',
  'settings.global.write',
];

/** Chooses the app partition a control acts on; omitted fields mean the host's primary one. */
export interface FakeSettingsPartition {
  readonly appId?: string;
  readonly environment?: SettingsEnvironment;
}

/** One authorization the host actually evaluated, for target/partition assertions. */
export interface FakeAuthorizationRecord {
  readonly principalId: string;
  readonly permission: string;
  readonly workspaceId: string;
  readonly entityType?: string | undefined;
  readonly entityId?: string | undefined;
  readonly appId?: string | undefined;
  readonly environment?: SettingsEnvironment | undefined;
}

/** A deterministic hold: `entered` resolves once the call is parked, `release` resumes it. */
export interface FakeHold {
  readonly entered: Promise<void>;
  release(): void;
}

/** The fake host a fixture exposes, with the controls its tests need. */
export interface FakeSettingsHost {
  readonly policy: SettingsAppPolicy;
  readonly authorize: SettingsAuthorizeFn;
  readonly principals: SettingsPrincipalLookupPort;
  closeKillSwitch(required?: FakeSettingsPartition): void;
  openKillSwitch(required?: FakeSettingsPartition): void;
  isKillSwitchOpen(required?: FakeSettingsPartition): boolean;
  grantPermission(required: { permission: string } & FakeSettingsPartition): void;
  denyPermission(required: { permission: string } & FakeSettingsPartition): void;
  revokePrincipal(required: { principalId: string } & FakeSettingsPartition): void;
  restorePrincipal(required: { principalId: string } & FakeSettingsPartition): void;
  /** Replaces the workspace/namespace an app+environment maps to; bumps the policy generation. */
  setHostMapping(required: { appId: string; environment: SettingsEnvironment; binding: SettingsHostBinding }): void;
  /** Removes an app+environment mapping; bumps the policy generation. */
  clearHostMapping(required: { appId: string; environment: SettingsEnvironment }): void;
  deactivateMember(required: { memberId: string }): void;
  activateMember(required: { memberId: string }): void;
  /** Parks the next host authorization; the returned hold resumes it. */
  holdNextAuthorization(): FakeHold;
  /** Parks the next principal lookup; the returned hold resumes it. */
  holdNextPrincipalLookup(): FakeHold;
  /** How many times the host authorizer actually ran. */
  authorizationCalls(): number;
  /** The last authorization parameters, including the target sent as `entityId`. */
  lastAuthorization(): FakeAuthorizationRecord | null;
}

/** Options for {@link createFakeSettingsHost}. */
export interface FakeSettingsHostOptions extends FakeSettingsPartition {
  readonly killSwitchOpen?: boolean;
}

interface PartitionState {
  killSwitchOpen: boolean;
  readonly granted: Set<string>;
  readonly revoked: Set<string>;
}

interface Barrier {
  readonly entered: Promise<void>;
  readonly released: Promise<void>;
  markEntered(): void;
  release(): void;
}

function createBarrier(): Barrier {
  let markEntered!: () => void;
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  return { entered, released, markEntered: () => markEntered(), release: () => release() };
}

function hold(barrier: Barrier): FakeHold {
  return { entered: barrier.entered, release: () => barrier.release() };
}

/**
 * Creates the fake host. Two preview apps map to the same workspace with different namespaces,
 * which is what makes feed and cache partitioning observable.
 *
 * @example const host = createFakeSettingsHost();
 * @complexity O(1) construction.
 */
export function createFakeSettingsHost(required: FakeSettingsHostOptions = {}): FakeSettingsHost {
  const primary = {
    appId: required.appId ?? 'synthetic-app',
    environment: required.environment ?? 'preview',
  };
  const mappings = new Map<string, SettingsHostBinding>([
    ['synthetic-app|preview', { workspaceId: 'synthetic-workspace', namespace: 'core.synthetic' }],
    ['synthetic-other-app|preview', { workspaceId: 'synthetic-workspace', namespace: 'core.synthetic-other' }],
  ]);
  const allowedApps = new Set(['synthetic-app', 'synthetic-other-app']);
  const members = new Map<string, Set<string>>([
    ['synthetic-workspace', new Set(['synthetic-actor', 'synthetic-member'])],
    ['other-workspace', new Set(['foreign-member'])],
  ]);
  const inactiveMembers = new Set<string>();
  const partitions = new Map<string, PartitionState>();
  const generations = new Map<string, number>();
  let calls = 0;
  let last: FakeAuthorizationRecord | null = null;
  let authorizationBarrier: Barrier | null = null;
  let principalBarrier: Barrier | null = null;

  const partitionKey = (choice: FakeSettingsPartition = {}): string =>
    `${choice.appId ?? primary.appId}|${choice.environment ?? primary.environment}`;
  const partition = (choice: FakeSettingsPartition = {}): PartitionState => {
    const key = partitionKey(choice);
    let state = partitions.get(key);
    if (!state) {
      state = {
        killSwitchOpen: key === partitionKey(primary) ? (required.killSwitchOpen ?? true) : true,
        granted: new Set(DEFAULT_GRANTED),
        revoked: new Set(),
      };
      partitions.set(key, state);
    }
    return state;
  };
  const policyChanged = (choice: FakeSettingsPartition = {}): void => {
    const key = partitionKey(choice);
    generations.set(key, (generations.get(key) ?? 0) + 1);
  };

  return {
    policy: {
      isAppAllowed: ({ appId }) => allowedApps.has(appId),
      killSwitch: { isOpen: ({ appId, environment }) => partition({ appId, environment }).killSwitchOpen },
      resolveHost: ({ appId, environment }) => mappings.get(`${appId}|${environment}`) ?? null,
      generation: ({ appId, environment }) => generations.get(partitionKey({ appId, environment })) ?? 0,
    },
    authorize: async params => {
      calls += 1;
      last = { ...params };
      const barrier = authorizationBarrier;
      if (barrier) {
        barrier.markEntered();
        await barrier.released;
      }
      const state = partition(params);
      if (state.revoked.has(params.principalId)) return { allowed: false, reason: 'grant revoked' };
      if (!state.granted.has(params.permission)) {
        return { allowed: false, reason: `permission ${params.permission} is not granted` };
      }
      return { allowed: true, reason: 'synthetic grant' };
    },
    principals: {
      findActiveById: async ({ workspaceId, id }) => {
        const barrier = principalBarrier;
        if (barrier) {
          barrier.markEntered();
          await barrier.released;
        }
        if (inactiveMembers.has(id)) return null;
        return members.get(workspaceId)?.has(id) ? { id } : null;
      },
    },
    closeKillSwitch: (choice = {}) => { partition(choice).killSwitchOpen = false; policyChanged(choice); },
    openKillSwitch: (choice = {}) => { partition(choice).killSwitchOpen = true; policyChanged(choice); },
    isKillSwitchOpen: (choice = {}) => partition(choice).killSwitchOpen,
    grantPermission: ({ permission, ...choice }) => { partition(choice).granted.add(permission); },
    denyPermission: ({ permission, ...choice }) => { partition(choice).granted.delete(permission); },
    revokePrincipal: ({ principalId, ...choice }) => { partition(choice).revoked.add(principalId); },
    restorePrincipal: ({ principalId, ...choice }) => { partition(choice).revoked.delete(principalId); },
    setHostMapping: ({ appId, environment, binding }) => {
      mappings.set(`${appId}|${environment}`, binding);
      policyChanged({ appId, environment });
    },
    clearHostMapping: ({ appId, environment }) => {
      mappings.delete(`${appId}|${environment}`);
      policyChanged({ appId, environment });
    },
    deactivateMember: ({ memberId }) => { inactiveMembers.add(memberId); },
    activateMember: ({ memberId }) => { inactiveMembers.delete(memberId); },
    holdNextAuthorization: () => {
      const barrier = createBarrier();
      authorizationBarrier = barrier;
      return {
        entered: barrier.entered,
        release: () => {
          if (authorizationBarrier === barrier) authorizationBarrier = null;
          barrier.release();
        },
      };
    },
    holdNextPrincipalLookup: () => {
      const barrier = createBarrier();
      principalBarrier = barrier;
      return {
        entered: barrier.entered,
        release: () => {
          if (principalBarrier === barrier) principalBarrier = null;
          barrier.release();
        },
      };
    },
    authorizationCalls: () => calls,
    lastAuthorization: () => last,
  };
}
