import path from 'node:path';
import { createInstallModule, type InstallAgentPluginOptional, type InstallAgentPluginRequired } from './install.js';
import { createUninstallModule } from './uninstall.js';
import { AgentPluginActivationsBusyError, createActivationModule, type AgentPluginActivations } from './activation.js';
import { FileLockTimeoutError, FileLockLostError } from "@jini-ai/core/contracts/runtime";
import { createResolveAgentPluginRefsModule } from './resolve-agent-plugin-refs.js';
import { createPersistentStateModule } from './persistent-state.js';
import { createInstalledPackageIndex } from './installed-package-index.js';
import { provisionAgentPluginMcp } from './mcp-provisioning.js';
import { planAgentPluginUpdate, type AgentPluginUpdatePlan } from '../core/update-plan.js';
import { describeAgentPluginCompatibility, agentPluginDependentWarnings } from './compatibility.js';
import { AgentPluginHostIncompatibleError } from '../core/host-incompatible-error.js';
import { createAgentPluginUpdateStore, isMissing, settleAgentPluginUpdateJournal, type AgentPluginUpdateJournal } from './update-store.js';
import { AgentPluginUpdateError } from '../core/update-error.js';
import type { AgentPluginLifecyclePorts } from './ports.js';
import type { InstalledAgentPlugin } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

export interface UpdateAgentPluginRequired extends InstallAgentPluginRequired {
  readonly pluginId: string;
  /** The digest the operator previewed; any other live revision refuses with PLUGIN_CHANGED. */
  readonly expectedOldDigest: string;
  /** The authenticated principal, recorded in the update audit. */
  readonly actor: string;
  /** Host owns settings schemas; archives never supply executable migrations or snapshot code.
   * Return a NON-SECRET summary only: it is persisted (0600) in the journal and update history. */
  readonly snapshotSettings: (required: { workspaceId: string; pluginId: string }, optional: Record<string, never>) => Promise<unknown>;
}
export interface UpdateAgentPluginResult {
  readonly plugin: InstalledAgentPlugin;
  readonly enabled: boolean;
  readonly alreadyInstalled: boolean;
  readonly warnings: readonly string[];
}
type InstallAgentPluginPort = (required: InstallAgentPluginRequired, optional: InstallAgentPluginOptional) => Promise<InstalledAgentPlugin>;

interface UpdateTarget {
  readonly previous: InstalledAgentPlugin;
  readonly installed: readonly InstalledAgentPlugin[];
  readonly activations: AgentPluginActivations;
  readonly enabled: boolean;
}
interface UpdateTransaction {
  readonly required: UpdateAgentPluginRequired;
  readonly store: ReturnType<typeof createAgentPluginUpdateStore>;
  readonly target: UpdateTarget;
  readonly candidate: InstalledAgentPlugin;
  readonly publish: () => Promise<InstalledAgentPlugin>;
}

const PLAN_REFUSALS: Partial<Record<AgentPluginUpdatePlan['action'], { code: string; message: string }>> = {
  'downgrade-refused': { code: 'PLUGIN_DOWNGRADE_REFUSED', message: 'Plugin downgrades are refused.' },
  'id-mismatch': { code: 'PLUGIN_ID_MISMATCH', message: 'Choose a candidate for this plugin.' },
};

/** Verifies and stages the candidate through the installer, then runs the transaction in its
 * publish guard. @throws AgentPluginUpdateError, AgentPluginHostIncompatibleError, install errors. */
async function updateAgentPlugin({ scope, required }: {
  scope: UpdateScope;
  required: UpdateAgentPluginRequired;
}): Promise<UpdateAgentPluginResult> {
  const input = { ...required, layout: scope.ports.layout };
  const outcomes: UpdateAgentPluginResult[] = [];
  await scope.installAgentPlugin(input, { publishGuard: async ({ plugin, publish }) => {
    const outcome = await updateLocked({ scope, required: input, candidate: plugin, publish });
    outcomes.push(outcome);
    return outcome.plugin;
  } });
  const [outcome] = outcomes;
  if (!outcome) throw new AgentPluginUpdateError({ code: 'PLUGIN_UPDATE_NOT_RUN', message: 'The installer did not run the update transaction.' });
  return outcome;
}

/** All validation precedes the first live-state mutation. @complexity O(p) installed plugins. */
async function updateLocked({ scope, required, candidate, publish }: {
  scope: UpdateScope;
  required: UpdateAgentPluginRequired;
  candidate: InstalledAgentPlugin;
  publish: () => Promise<InstalledAgentPlugin>;
}): Promise<UpdateAgentPluginResult> {
  // The installer locked the candidate's id; refuse before reading another plugin's state.
  if (candidate.pluginId !== required.pluginId) throw new AgentPluginUpdateError(PLAN_REFUSALS['id-mismatch']!);
  const store = createAgentPluginUpdateStore({ ports: scope.ports, workspaceId: required.workspaceId, pluginId: required.pluginId });
  await settleAgentPluginUpdateJournal({ store });
  const target = await readTarget({ scope, required });
  const plan = planAgentPluginUpdate({ installed: { ...target.previous, enabled: target.enabled }, candidate });
  if (plan.action === 'none') return { plugin: target.previous, enabled: target.enabled, alreadyInstalled: true, warnings: [] };
  const refusal = PLAN_REFUSALS[plan.action];
  if (refusal) throw new AgentPluginUpdateError(refusal);
  const reviewed = await warningInputs(scope, required, target, candidate);
  const warnings = admissionWarnings({ target: reviewed, candidate, planWarnings: plan.warnings });
  const plugin = await performUpdate({ scope, transaction: { required, store, target, candidate, publish } });
  return { plugin, enabled: target.enabled, alreadyInstalled: false, warnings };
}

/** Exactly one live revision at the previewed digest, operator-installed, with a readable decision. */
async function readTarget({ scope, required }: {
  scope: UpdateScope;
  required: UpdateAgentPluginRequired;
}): Promise<UpdateTarget> {
  const workspaceRoot = scope.ports.layout.forWorkspace({ workspaceId: required.workspaceId }).root;
  const installed = await scope.refs.listInstalledPlugins(workspaceRoot, { pluginId: required.pluginId });
  const matches = installed.filter(plugin => plugin.pluginId === required.pluginId);
  if (matches.length !== 1 || matches[0]!.archiveDigest !== required.expectedOldDigest) {
    throw new AgentPluginUpdateError({ code: 'PLUGIN_CHANGED', message: 'The installed plugin changed; preview it again.' });
  }
  const previous = matches[0]!;
  if (await scope.activation.isAgentPluginRecordedAsBundled(workspaceRoot, previous.pluginId)) {
    throw new AgentPluginUpdateError({ code: 'PLUGIN_BUNDLED', message: 'Bundled plugins are managed by the host.' });
  }
  const verdict = await scope.activation.resolveAgentPluginActivation(workspaceRoot, previous.pluginId);
  if (verdict.verdict === 'undetermined') throw new AgentPluginUpdateError({ code: 'PLUGIN_ACTIVATION_UNKNOWN', message: 'Repair this plugin scope.activation record before updating.' });
  const activations = await scope.activation.readAgentPluginActivations(workspaceRoot);
  return { previous, installed, activations, enabled: verdict.verdict === 'active' };
}

async function warningInputs(scope: UpdateScope, required: UpdateAgentPluginRequired, target: UpdateTarget, candidate: InstalledAgentPlugin) {
  const losesCapability = target.previous.provides?.some(id => !candidate.provides?.includes(id));
  if (!losesCapability && !candidate.requires?.length) return target;
  const workspaceRoot = scope.ports.layout.forWorkspace({ workspaceId: required.workspaceId }).root;
  const others = await scope.refs.listInstalledPlugins(workspaceRoot, { include: id => id !== required.pluginId });
  return { ...target, installed: [...target.installed, ...others] };
}

/** An enabled plugin must stay host-compatible; requirement and dependent losses only warn. */
function admissionWarnings({ target, candidate, planWarnings }: {
  target: UpdateTarget; candidate: InstalledAgentPlugin; planWarnings: readonly string[];
}, _optional = {}): string[] {
  const { previous, installed, activations } = target;
  const compatibility = describeAgentPluginCompatibility({ plugin: candidate, installed, activations });
  if (target.enabled && !compatibility.hostOk) throw new AgentPluginHostIncompatibleError({ pluginId: candidate.pluginId });
  return [...planWarnings, ...compatibility.missingRequires.map(id => `Needs ${id}`),
    ...agentPluginDependentWarnings({ plugin: previous, installed, activations, nextProvides: candidate.provides ?? [] })];
}

/** Records intent, switches revisions, then files the audit. A failed audit filing after commit
 * does not undo the update: the committed journal stays and the next update or boot files it. */
async function performUpdate({ scope, transaction }: {
  scope: UpdateScope;
  transaction: UpdateTransaction;
}): Promise<InstalledAgentPlugin> {
  const journal = await beginJournal({ scope, ...transaction });
  const installed = await switchRevision({ scope, ...transaction, journal });
  try { await transaction.store.finish({ journal: { ...journal, state: 'committed', result: 'updated' } }); }
  catch {
    scope.ports.onEvent?.({ event: 'agent-plugin-update-audit-deferred', message: `Plugin '${journal.pluginId}': the committed update will be filed in its history at the next boot.` });
  }
  return installed;
}

async function beginJournal({ scope, required, store, target, candidate }: UpdateTransaction & { scope: UpdateScope }): Promise<AgentPluginUpdateJournal> {
  const { previous, enabled } = target;
  const settingsSnapshot = await required.snapshotSettings({ workspaceId: required.workspaceId, pluginId: previous.pluginId }, {});
  const journal: AgentPluginUpdateJournal = { schemaVersion: 1, state: 'pending', transactionId: scope.ports.ids.newId(),
    pluginId: previous.pluginId, actor: required.actor, enabled, fromDigest: previous.archiveDigest,
    toDigest: candidate.archiveDigest, fromVersion: previous.version, toVersion: candidate.version,
    settingsSnapshot, startedAt: new Date(scope.ports.clock.nowMs()).toISOString() };
  await store.prepare({});
  // A copy of this same digest retained by an earlier committed update (kept for in-flight runs
  // until boot) holds identical bytes and would make the rollback rename fail, so it is removed,
  // and only when present: the rename cannot replace a non-empty directory. A run still reading
  // that retained copy loses it here (the same bytes stay live at package/sha256/<digest> until
  // the switch below). Done before recording intent, so recovery never sees both a stale copy
  // and a live old revision.
  const staleCopy = store.rollbackRoot({ digest: journal.fromDigest });
  if (await store.realDirectoryExists({ root: staleCopy })) await scope.removal.removeFrozenPackageTree(staleCopy);
  await store.write({ journal });
  return journal;
}

/** The live-state switch. Any failure restores the old revision; a failed restore keeps the
 * journal for boot and reports PLUGIN_ROLLBACK_INCOMPLETE carrying both errors. The candidate is
 * re-enabled only after its MCP roster is provisioned, so an MCP failure leaves it off even when
 * the rollback that follows cannot finish. */
async function switchRevision({ scope, required, store, target, publish, journal }: UpdateTransaction & { scope: UpdateScope; journal: AgentPluginUpdateJournal }): Promise<InstalledAgentPlugin> {
  const { workspaceId } = required;
  await disableBeforeSwitch({ scope, workspaceId, store, journal });
  let current = journal;
  try {
    await freezeRollback({ scope, store, previous: target.previous });
    const installed = await publish();
    // `current` follows the durable record: recovery re-provisions MCP only once `published` is on disk.
    const published: AgentPluginUpdateJournal = { ...journal, state: 'published' };
    await store.write({ journal: published });
    current = published;
    await provisionAgentPluginMcp({ mcpProvisioning: scope.ports.mcpProvisioning, workspaceId, installed });
    await setActivation({ scope, workspaceId, journal, enabled: journal.enabled });
    await store.write({ journal: { ...journal, state: 'committed', result: 'updated' } });
    return installed;
  } catch (cause) {
    throw await rollBackAfterFailure({ scope, workspaceId, journal: current, cause });
  }
}

/** If the first switch-off fails no byte has moved and scope.activation is unchanged, so there is
 * nothing to recover: the intent is dropped instead of being left pending for boot. */
async function disableBeforeSwitch({ scope, workspaceId, store, journal }: {
  scope: UpdateScope;
  workspaceId: string;
  store: UpdateTransaction['store'];
  journal: AgentPluginUpdateJournal;
}): Promise<void> {
  try { await setActivation({ scope, workspaceId, journal, enabled: false }); }
  catch (cause) { await store.clear({}); throw cause; }
}

/** Moves the old revision out of `package/sha256` (reusing uninstall's staging move) and refreezes it. */
async function freezeRollback({ scope, store, previous }: {
  scope: UpdateScope;
  store: UpdateTransaction['store'];
  previous: InstalledAgentPlugin;
}): Promise<void> {
  const rollbackRoot = store.rollbackRoot({ digest: previous.archiveDigest });
  await scope.removal.stageForRemoval(path.dirname(previous.packageRoot), previous.packageRoot, { quarantined: rollbackRoot });
  await scope.ports.filesystem.chmod(rollbackRoot, 0o555);
}

async function rollBackAfterFailure({ scope, workspaceId, journal, cause }: {
  scope: UpdateScope;
  workspaceId: string;
  journal: AgentPluginUpdateJournal;
  cause: unknown;
}): Promise<unknown> {
  try {
    await restoreUpdate({ scope, workspaceId, journal });
    return cause;
  } catch (rollbackError) {
    return new AgentPluginUpdateError({ code: 'PLUGIN_ROLLBACK_INCOMPLETE', message: 'The update failed and its rollback did not finish; restart the host to recover.' },
      { cause: new AggregateError([cause, rollbackError], 'update failure, then rollback failure') });
  }
}

async function setActivation({ scope, workspaceId, journal, enabled }: {
  scope: UpdateScope;
  workspaceId: string;
  journal: AgentPluginUpdateJournal;
  enabled: boolean;
}) {
  return scope.activation.setAgentPluginActivation({ workspaceRoot: scope.ports.layout.forWorkspace({ workspaceId }).root,
    pluginId: journal.pluginId, enabled, actor: journal.actor }, { origin: 'operator-installed' });
}

/** Idempotent recovery (automatic rollback restore, exempt from downgrade planning): remove the
 * candidate, put the old revision back live and frozen, re-provision its MCP roster when the
 * candidate may have been provisioned (journal reached `published`), and only then restore its
 * scope.activation decision. Any failure restoring bytes keeps the journal for the next boot, including
 * failure after the restore rename.
 *
 * MCP re-provisioning is attempted at boot too, not skipped: provisioning writes host-owned roster
 * records naming the candidate's servers, and nothing guarantees the host rebuilds them from the
 * installed bytes at start. A host whose boot binding has no MCP port (it throws) therefore gets the
 * degraded outcome below rather than a journal that fails every boot.
 */
async function restoreUpdate({ scope, workspaceId, journal }: {
  scope: UpdateScope;
  workspaceId: string;
  journal: AgentPluginUpdateJournal;
}): Promise<void> {
  const store = createAgentPluginUpdateStore({ ports: scope.ports, workspaceId, pluginId: journal.pluginId });
  const oldRoot = store.liveRoot({ digest: journal.fromDigest });
  await setActivation({ scope, workspaceId, journal, enabled: false });
  await restoreOldBytes({ scope, store, journal, oldRoot });
  if (journal.state === 'published' && !await reprovisionOld({ scope, workspaceId, journal, oldRoot })) {
    scope.ports.onEvent?.({ event: 'agent-plugin-update-recovered-disabled', message: `Plugin '${journal.pluginId}': the previous revision is back but its MCP servers could not be re-provisioned; it stays off until an operator enables it.` });
  } else {
    await setActivation({ scope, workspaceId, journal, enabled: journal.enabled });
  }
  await store.finish({ journal: { ...journal, result: 'rolled-back' } });
}

/** Removes the candidate and puts the old revision back live. Refreezing runs whichever branch
 * ran, so a crash between an earlier reinstate rename and its refreeze is repaired here.
 * @throws AgentPluginUpdateError PLUGIN_ROLLBACK_MISSING, PLUGIN_UPDATE_PATH_UNSAFE. */
async function restoreOldBytes({ scope, store, journal, oldRoot }: {
  scope: UpdateScope;
  store: UpdateTransaction['store'];
  journal: AgentPluginUpdateJournal;
  oldRoot: string;
}): Promise<void> {
  const rollbackRoot = store.rollbackRoot({ digest: journal.fromDigest });
  const oldLive = await store.realDirectoryExists({ root: oldRoot });
  if (!oldLive && !await store.realDirectoryExists({ root: rollbackRoot })) {
    throw new AgentPluginUpdateError({ code: 'PLUGIN_ROLLBACK_MISSING', message: 'Previous plugin bytes are missing; recovery is required.' });
  }
  const candidateRoot = store.liveRoot({ digest: journal.toDigest });
  if (await store.realDirectoryExists({ root: candidateRoot })) await scope.removal.removeFrozenPackageTree(candidateRoot);
  // A read-only directory cannot be renamed, so unfreeze the rollback root before moving it back.
  if (!oldLive) {
    await scope.ports.filesystem.chmod(rollbackRoot, 0o700);
    await scope.ports.filesystem.rename(rollbackRoot, oldRoot);
  }
  await scope.ports.filesystem.chmod(oldRoot, 0o555);
}

/** @returns false when the old revision's MCP roster could not be re-provisioned; the bytes are
 * already back, so the caller degrades to "restored but off" instead of wedging the journal.
 * @throws a lock wait ({@link isLockWait}) unchanged: it says nothing about the roster, so it must
 *   reach the retry path with the journal kept, never be turned into "restored but off". */
async function reprovisionOld({ scope, workspaceId, journal, oldRoot }: {
  scope: UpdateScope;
  workspaceId: string;
  journal: AgentPluginUpdateJournal;
  oldRoot: string;
}): Promise<boolean> {
  try {
    const installed = await scope.index.indexInstalledRoot({ packageRoot: oldRoot, archiveDigest: journal.fromDigest });
    await provisionAgentPluginMcp({ mcpProvisioning: scope.ports.mcpProvisioning, workspaceId, installed });
    return true;
  } catch (error) {
    if (isLockWait({ error })) throw error;
    return false;
  }
}

/** How long background recovery waits before each new attempt after a lock wait at boot. */
const RECOVERY_RETRY_DELAYS_MS = [5_000, 30_000, 120_000, 600_000] as const;

/** A wait on another process's lock (the plugin's own lock or the activations lock). It says nothing
 * about whether the plugin is healthy, so it must never be treated as an unrecovered update. */
function isLockWait({ error }: { error: unknown }, _optional = {}): boolean {
  return error instanceof FileLockTimeoutError || error instanceof FileLockLostError || error instanceof AgentPluginActivationsBusyError;
}

/** Boot only, before serving runs: recover incomplete switches, file committed audits, then
 * collect retained rollback bytes. One plugin's failure does not stop the others; the first
 * failure is rethrown afterwards. A plugin whose lock could not be taken in time is never switched
 * off for it: boot goes on and recovery retries in the background (named log lines).
 * Bundled plugins have no update journal and get no decisions.
 * @complexity O(p + f) workspace entries and retained rollback files.
 */
async function reconcileAgentPluginUpdates({ scope, workspaceId }: { scope: UpdateScope; workspaceId: string }): Promise<void> {
  const failures: unknown[] = [];
  const waiting: string[] = [];
  for (const pluginId of await listPluginStateIds({ scope, workspaceId })) {
    try {
      await reconcileUnderLock({ scope, workspaceId, pluginId });
    } catch (error) {
      if (isLockWait({ error })) {
        waiting.push(pluginId);
        scope.ports.onEvent?.({ event: 'agent-plugin-update-recovery-waiting', pluginId, message: `Plugin '${pluginId}': another process is holding its lock, so finishing an interrupted update is waiting. The plugin keeps its current on/off setting and recovery will retry in the background.` });
        continue;
      }
      failures.push(error);
      scope.ports.onEvent?.({ event: 'agent-plugin-update-recovery-failed', message: `Plugin '${pluginId}': an interrupted update could not be recovered (${errorCode({ error })}); it is kept off until a later boot recovers it.` });
    }
  }
  for (const pluginId of waiting) void retryRecoveryInBackground({ scope, workspaceId, pluginId }).catch(() => undefined);
  if (failures.length) throw failures[0];
}

async function reconcileUnderLock({ scope, workspaceId, pluginId }: { scope: UpdateScope; workspaceId: string; pluginId: string }): Promise<void> {
  const workspaceRoot = scope.ports.layout.forWorkspace({ workspaceId }).root;
  // Recovery removes and restores packages, so it takes the locks in the order an install does.
  await scope.persistent.withIdentityLock({ workspaceRoot, run: () =>
    scope.persistent.withPluginLock({ workspaceRoot, pluginId, run: () => reconcilePlugin({ scope, workspaceId, pluginId }) }) });
}

/** Retries a recovery that waited on a lock, a few times with growing pauses. Never disables the
 * plugin; a failure that is not a lock wait is logged and ends the retries (the journal stays for
 * the next boot). @complexity O(r) attempts, each one a full recovery of one plugin. */
async function retryRecoveryInBackground({ scope, workspaceId, pluginId }: { scope: UpdateScope; workspaceId: string; pluginId: string }): Promise<void> {
  for (const delayMs of RECOVERY_RETRY_DELAYS_MS) {
    await (scope.ports.clock.sleepInBackground ?? scope.ports.clock.sleep)({ ms: delayMs });
    try {
      await reconcileUnderLock({ scope, workspaceId, pluginId });
      scope.ports.onEvent?.({ event: 'agent-plugin-update-recovery-resumed', pluginId, message: `Plugin '${pluginId}': the lock was released and the interrupted update has now been recovered.` });
      return;
    } catch (error) {
      if (isLockWait({ error })) continue;
      scope.ports.onEvent?.({ event: 'agent-plugin-update-recovery-failed', pluginId, message: `Plugin '${pluginId}': an interrupted update could not be recovered on retry (${errorCode({ error })}); it is kept off until a later boot recovers it.` });
      return;
    }
  }
  scope.ports.onEvent?.({ event: 'agent-plugin-update-recovery-gave-up', pluginId, message: `Plugin '${pluginId}': its lock stayed busy through every background retry. It keeps its current on/off setting and recovery will try again at the next boot.` });
}

/** Workspace entries that can be plugin state roots. Reserved names (staging, packages, memory,
 * data) and invalid ids are rejected by the layout itself and are skipped, never locked. */
async function listPluginStateIds({ scope, workspaceId }: { scope: UpdateScope; workspaceId: string }): Promise<string[]> {
  const workspace = scope.ports.layout.forWorkspace({ workspaceId });
  let entries;
  try { entries = await scope.ports.filesystem.readdir(workspace.root, { withFileTypes: true }); }
  catch (error) {
    if (!isMissing({ error })) throw error;
    return [];
  }
  return entries.filter(entry => entry.isDirectory() && isPluginStateRoot({ workspace, pluginId: entry.name })).map(entry => entry.name);
}

function isPluginStateRoot({ workspace, pluginId }: { workspace: ReturnType<AgentPluginLifecyclePorts['layout']['forWorkspace']>; pluginId: string }): boolean {
  try { workspace.pluginRootDir({ pluginId }); return true; }
  catch { return false; }
}

async function reconcilePlugin({ scope, workspaceId, pluginId }: {
  scope: UpdateScope;
  workspaceId: string;
  pluginId: string;
}): Promise<void> {
  const store = createAgentPluginUpdateStore({ ports: scope.ports, workspaceId, pluginId });
  const switchOff = (error: unknown) => switchOffUnrecovered({ scope, workspaceId, pluginId, error });
  const journal = await store.read({}).catch(switchOff);
  // A committed update only needs finishing; any other journal is rolled back.
  const committed = journal?.state === 'committed';
  if (journal && committed) await store.finish({ journal });
  if (journal && !committed) await restoreUpdate({ scope, workspaceId, journal }).catch(switchOff);
  for (const rollbackRoot of await store.listRollbackRoots({})) await scope.removal.removeFrozenPackageTree(rollbackRoot);
}

/** Unrecovered = off (except a lock wait, see below): an unreadable journal or a failed restore switches the plugin off (best
 * effort; the journal stays, so the next boot retries) and rethrows. A failure only filing a
 * committed audit or collecting rollback bytes never reaches here. Bundled plugins never get a
 * journal from this module and are never touched. */
async function switchOffUnrecovered({ scope, workspaceId, pluginId, error }: {
  scope: UpdateScope;
  workspaceId: string;
  pluginId: string;
  error: unknown;
}): Promise<never> {
  // A busy lock proves nothing about the plugin: leave it as it is; the caller retries in the background.
  if (isLockWait({ error })) throw error;
  const workspaceRoot = scope.ports.layout.forWorkspace({ workspaceId }).root;
  try {
    if (!await scope.activation.isAgentPluginRecordedAsBundled(workspaceRoot, pluginId)) {
      await scope.activation.setAgentPluginActivation({ workspaceRoot, pluginId, enabled: false, actor: 'system:update-recovery' }, { origin: 'operator-installed' });
    }
  } catch { /* best effort: the retained journal keeps refusing mutations until a boot recovers it */ }
  throw error;
}

function errorCode({ error }: { error: unknown }, _optional = {}): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'unknown error';
}

/** What the update transaction needs from its host: the ports plus the sibling lifecycle modules. */
interface UpdateScope {
  readonly ports: AgentPluginLifecyclePorts;
  readonly installAgentPlugin: InstallAgentPluginPort;
  readonly activation: ReturnType<typeof createActivationModule>;
  readonly removal: ReturnType<typeof createUninstallModule>;
  readonly refs: ReturnType<typeof createResolveAgentPluginRefsModule>;
  readonly persistent: ReturnType<typeof createPersistentStateModule>;
  readonly index: ReturnType<typeof createInstalledPackageIndex>;
}

/** Update transaction owner for operator-installed plugins (bundled ones stay seed-managed).
 *
 * Runs inside the installer's identity lock and per-plugin file lock (the publish guard), so it is
 * serialized against enable/disable/uninstall, which take the same plugin lock. Nothing called in
 * the guard re-takes that lock: activation writes use their own activations.json lock.
 *
 * Invariant: never two live digests. The old revision moves to a frozen rollback area outside
 * `package/sha256` before the candidate is published; a per-plugin journal (pending -> published ->
 * committed) lets boot reconciliation restore it if the process dies before commit.
 *
 * Documented behavior:
 * - In-flight MCP calls against the old revision may fail once the roster is re-provisioned.
 * - Running chats keep the skill text they already captured; new runs resolve the new revision.
 * - Rollback bytes are retained after commit (a run may still read them) and collected by the next
 *   boot's reconciliation, when no run can hold those paths.
 * - Plugin data and memory directories carry over untouched. A rollback restores package bytes and
 *   activation only; it does NOT revert data, memory or settings written while the candidate ran.
 *   The settings snapshot is an audit record, not a restore source.
 * - Caches: this package keeps no cache of skill prompt indexes or search ranking keyed by plugin
 *   (search ranking is computed per call from the installed list; per-run automatic-use state is
 *   per run; module imports are keyed by the digest path), so a switch has nothing to invalidate.
 */
export function createUpdateModule(ports: AgentPluginLifecyclePorts, optional: { installAgentPlugin?: InstallAgentPluginPort } = {}) {
  const scope: UpdateScope = {
    ports,
    installAgentPlugin: optional.installAgentPlugin ?? createInstallModule(ports).installAgentPlugin,
    activation: createActivationModule(ports),
    removal: createUninstallModule(ports),
    refs: createResolveAgentPluginRefsModule(ports),
    persistent: createPersistentStateModule(ports),
    index: createInstalledPackageIndex({ ports }),
  };
  return {
    updateAgentPlugin: (required: UpdateAgentPluginRequired, _optional: Record<string, never> = {}) => updateAgentPlugin({ scope, required }),
    reconcileAgentPluginUpdates: ({ workspaceId }: { workspaceId: string }, _optional: Record<string, never> = {}) => reconcileAgentPluginUpdates({ scope, workspaceId }),
  };
}

