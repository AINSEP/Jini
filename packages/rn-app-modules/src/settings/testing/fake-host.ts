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

/** One parkable call site: `park` waits while a hold is armed, `hold` arms the next one. */
interface HoldSlot {
  park(): Promise<void>;
  hold(): FakeHold;
}

function createHoldSlot(): HoldSlot {
  let current: Barrier | null = null;
  return {
    async park() {
      const barrier = current;
      if (!barrier) return;
      barrier.markEntered();
      await barrier.released;
    },
    hold() {
      const barrier = createBarrier();
      current = barrier;
      return {
        entered: barrier.entered,
        release: () => {
          if (current === barrier) current = null;
          barrier.release();
        },
      };
    },
  };
}

/** Switch, grant and revocation state per app+environment, plus its policy generation. */
interface PartitionStore {
  key(choice?: FakeSettingsPartition): string;
  get(choice?: FakeSettingsPartition): PartitionState;
  generation(choice: FakeSettingsPartition): number;
  bump(choice?: FakeSettingsPartition): void;
}

function createPartitionStore(
  primary: { appId: string; environment: SettingsEnvironment },
  primaryKillSwitchOpen: boolean,
): PartitionStore {
  const partitions = new Map<string, PartitionState>();
  const generations = new Map<string, number>();
  const key = (choice: FakeSettingsPartition = {}): string =>
    `${choice.appId ?? primary.appId}|${choice.environment ?? primary.environment}`;
  return {
    key,
    get(choice = {}) {
      const partitionKey = key(choice);
      let state = partitions.get(partitionKey);
      if (!state) {
        state = {
          killSwitchOpen: partitionKey === key(primary) ? primaryKillSwitchOpen : true,
          granted: new Set(DEFAULT_GRANTED),
          revoked: new Set(),
        };
        partitions.set(partitionKey, state);
      }
      return state;
    },
    generation: choice => generations.get(key(choice)) ?? 0,
    bump(choice = {}) {
      const partitionKey = key(choice);
      generations.set(partitionKey, (generations.get(partitionKey) ?? 0) + 1);
    },
  };
}

/** The synthetic directory: two preview apps sharing one workspace, plus workspace members. */
function createSyntheticDirectory() {
  return {
    mappings: new Map<string, SettingsHostBinding>([
      ['synthetic-app|preview', { workspaceId: 'synthetic-workspace', namespace: 'core.synthetic' }],
      ['synthetic-other-app|preview', { workspaceId: 'synthetic-workspace', namespace: 'core.synthetic-other' }],
    ]),
    allowedApps: new Set(['synthetic-app', 'synthetic-other-app']),
    members: new Map<string, Set<string>>([
      ['synthetic-workspace', new Set(['synthetic-actor', 'synthetic-member'])],
      ['other-workspace', new Set(['foreign-member'])],
    ]),
    inactiveMembers: new Set<string>(),
  };
}

type SyntheticDirectory = ReturnType<typeof createSyntheticDirectory>;

/** The authorizer half of the host: records each call, parks if held, then decides. */
function createFakeAuthorizer(store: PartitionStore, slot: HoldSlot) {
  let calls = 0;
  let last: FakeAuthorizationRecord | null = null;
  const authorize: SettingsAuthorizeFn = async params => {
    calls += 1;
    last = { ...params };
    await slot.park();
    const state = store.get(params);
    if (state.revoked.has(params.principalId)) return { allowed: false, reason: 'grant revoked' };
    if (!state.granted.has(params.permission)) {
      return { allowed: false, reason: `permission ${params.permission} is not granted` };
    }
    return { allowed: true, reason: 'synthetic grant' };
  };
  return { authorize, calls: () => calls, last: () => last };
}

function createPolicy(directory: SyntheticDirectory, store: PartitionStore): SettingsAppPolicy {
  return {
    isAppAllowed: ({ appId }) => directory.allowedApps.has(appId),
    killSwitch: { isOpen: ({ appId, environment }) => store.get({ appId, environment }).killSwitchOpen },
    resolveHost: ({ appId, environment }) => directory.mappings.get(`${appId}|${environment}`) ?? null,
    generation: ({ appId, environment }) => store.generation({ appId, environment }),
  };
}

function createPrincipals(directory: SyntheticDirectory, slot: HoldSlot): SettingsPrincipalLookupPort {
  return {
    findActiveById: async ({ workspaceId, id }) => {
      await slot.park();
      if (directory.inactiveMembers.has(id)) return null;
      return directory.members.get(workspaceId)?.has(id) ? { id } : null;
    },
  };
}

/** Test controls over policy and grants; every policy change bumps that partition's generation. */
function createPolicyControls(directory: SyntheticDirectory, store: PartitionStore) {
  return {
    closeKillSwitch: (choice: FakeSettingsPartition = {}) => { store.get(choice).killSwitchOpen = false; store.bump(choice); },
    openKillSwitch: (choice: FakeSettingsPartition = {}) => { store.get(choice).killSwitchOpen = true; store.bump(choice); },
    isKillSwitchOpen: (choice: FakeSettingsPartition = {}) => store.get(choice).killSwitchOpen,
    grantPermission: ({ permission, ...choice }: { permission: string } & FakeSettingsPartition) => {
      store.get(choice).granted.add(permission);
    },
    denyPermission: ({ permission, ...choice }: { permission: string } & FakeSettingsPartition) => {
      store.get(choice).granted.delete(permission);
    },
    revokePrincipal: ({ principalId, ...choice }: { principalId: string } & FakeSettingsPartition) => {
      store.get(choice).revoked.add(principalId);
    },
    restorePrincipal: ({ principalId, ...choice }: { principalId: string } & FakeSettingsPartition) => {
      store.get(choice).revoked.delete(principalId);
    },
    setHostMapping: ({ appId, environment, binding }: { appId: string; environment: SettingsEnvironment; binding: SettingsHostBinding }) => {
      directory.mappings.set(`${appId}|${environment}`, binding);
      store.bump({ appId, environment });
    },
    clearHostMapping: ({ appId, environment }: { appId: string; environment: SettingsEnvironment }) => {
      directory.mappings.delete(`${appId}|${environment}`);
      store.bump({ appId, environment });
    },
    deactivateMember: ({ memberId }: { memberId: string }) => { directory.inactiveMembers.add(memberId); },
    activateMember: ({ memberId }: { memberId: string }) => { directory.inactiveMembers.delete(memberId); },
  };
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
  const store = createPartitionStore(primary, required.killSwitchOpen ?? true);
  const directory = createSyntheticDirectory();
  const authorizationSlot = createHoldSlot();
  const principalSlot = createHoldSlot();
  const authorizer = createFakeAuthorizer(store, authorizationSlot);
  return {
    policy: createPolicy(directory, store),
    authorize: authorizer.authorize,
    principals: createPrincipals(directory, principalSlot),
    ...createPolicyControls(directory, store),
    holdNextAuthorization: () => authorizationSlot.hold(),
    holdNextPrincipalLookup: () => principalSlot.hold(),
    authorizationCalls: authorizer.calls,
    lastAuthorization: authorizer.last,
  };
}
