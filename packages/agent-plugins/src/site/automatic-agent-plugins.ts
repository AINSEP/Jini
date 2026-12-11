import { recordFailureCopy, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { orFallback } from '@jini-ai/core/errors/idioms';
import type { createAutomaticAgentPluginUse, readChatAgentPluginState, AutomaticAgentPluginPorts, ChatAgentPluginState, ChatAgentPlugins } from '../lifecycle/index.js';
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, optionalString, ToolInputError, type AgentToolDefinition, type Principal, type SurfaceEmitter, type ToolHandler } from '@jini-ai/core';
import type { AgentPluginGuidanceAttempt, AgentPluginGuidanceOffer, PrepareToolGuidance } from '@jini-ai/core/contracts/site/daemon';
import type { ChatDeleteSurfaceDeps } from '@jini-ai/core/contracts/site/daemon-surface-exchanges';
import type { PluginMaturity } from '../lifecycle/host-tools/index.js';
import type { AgentPluginPreferencesPort } from './service-ports.js';
import type { AgentPluginWorkspaceLayout } from '@jini-ai/core/contracts/headless/plugin-host';
import type { AgentPluginGuidanceSelectionOptions } from '../lifecycle/resolve-agent-plugin-refs.js';
import { draftAlwaysLoadedSkills, type AlwaysLoadedSkillDraft } from './always-loaded-skills.js';

export interface AutomaticPluginDeps {
  createAutomaticAgentPluginUse: typeof createAutomaticAgentPluginUse;
  readChatAgentPluginState: typeof readChatAgentPluginState;
  workspaceId: string;
  preferences: Pick<AgentPluginPreferencesPort, 'mode' | 'snapshot' | 'saveAuto'>;
  siteTitleReady: Promise<void>;
  list: (required: Record<string, never>, optional?: Record<string, never>) => Promise<readonly (Awaited<ReturnType<AutomaticAgentPluginPorts['list']>>[number] & { maturity?: PluginMaturity | undefined })[]>;
  rank: (required: Parameters<AutomaticAgentPluginPorts['rank']>[0], optional: { automatic: true }) => ReturnType<AutomaticAgentPluginPorts['rank']>;
  resolve: AutomaticAgentPluginPorts['resolve'];
  /** Explicit admission for system guidance in this principal's workspace. Wire prepareAlwaysLoadedSkills
   * into the executor when supplying this policy, so launch can deliver what preflight excludes. */
  allowAlwaysLoaded?: (required: { pluginId: string; workspaceId: string; principal: Principal }, optional?: Record<string, never>) => boolean | Promise<boolean>;
  formatPluginToolPointer: NonNullable<AutomaticAgentPluginPorts['formatPluginToolPointer']>;
  catalog: readonly AgentToolDefinition[];
  metadata: NonNullable<Parameters<typeof buildDomainRegistrations>[0]['metadata']>;
  derivedRisk: Parameters<typeof buildDomainRegistrations>[0]['derivedRisk'];
  catalogModule: string;
  copy: { preferenceBeforeAnswer: string; preferenceAfterAnswer: string; loadNotes: (required: { pluginId: string }) => Readonly<Record<string, string>> };
  warn: (error: unknown) => void;
  reporter?: Pick<ErrorReporter, 'record'>;
}

/** The feature's consent port; the assistant supplies its principal-bound exchange adapter. */
export type AskAgentPluginChoice<Surfaces extends ChatDeleteSurfaceDeps | undefined = ChatDeleteSurfaceDeps> = (required: {
  surfaces: Surfaces; principalId: string; emitSurface: SurfaceEmitter; signal: AbortSignal;
  workspaceId: string; conversationId: string; preferenceRevisionSeq: number; selected: readonly string[];
  matches: Parameters<AutomaticAgentPluginPorts['ask']>[0]['matches'];
}, optional?: Record<string, never>) => ReturnType<AutomaticAgentPluginPorts['ask']>;

type ScopedRunDeps = Omit<AutomaticPluginDeps, 'resolve'> & {
  resolveForEntry(required: { workspaceId: string }): AutomaticPluginDeps['resolve'];
};
type ScopedRunInput = { deps: ScopedRunDeps } & (
  | { surfaces: ChatDeleteSurfaceDeps; askAgentPluginChoice: AskAgentPluginChoice }
  | { surfaces?: undefined; askAgentPluginChoice: AskAgentPluginChoice<undefined> }
);
type BoundConsent = (required: Omit<Parameters<AskAgentPluginChoice>[0], 'surfaces'>) => ReturnType<AskAgentPluginChoice>;

function bindConsent(input: ScopedRunInput): BoundConsent {
  // Hosts that do not use Jini's exchange still receive the same scoped consent context.
  if (input.surfaces === undefined) return required => input.askAgentPluginChoice({ ...required, surfaces: undefined });
  const { surfaces, askAgentPluginChoice } = input;
  return required => askAgentPluginChoice({ ...required, surfaces });
}

export interface AutomaticPluginRun {
  principal: Principal; conversationId: string; state: ChatAgentPluginState; query: string; pinned: readonly string[];
  signal: AbortSignal; emitSurface: SurfaceEmitter;
  maxPromptArgBytes?: number | undefined;
  publish(input: { conversationId: string; state: ChatAgentPluginState; plugins: readonly { id: string; name: string }[] }): Promise<void>;
}
type Entry = { turnId: string; controller: ReturnType<typeof createAutomaticAgentPluginUse>; context: AutomaticPluginRun; abort: AbortController; pending: boolean; preflight?: Promise<string> | undefined; attempts: Set<string>; offerIds: Map<string, string>; maturities: Map<string, PluginMaturity | undefined>; mode: ChatAgentPlugins; resolve: AutomaticPluginDeps['resolve']; skillDrafts: Map<string, Promise<AlwaysLoadedSkillDraft | undefined>> };

  const chatKey = (context: AutomaticPluginRun) => JSON.stringify([context.principal.id, context.conversationId]);

  /** Release a detached, settled controller without deleting a replacement with the same id. O(1). */
  function releaseDetached(entry: Entry, turns: Map<string, Entry>): void {
    if (!entry.pending && !entry.attempts.size && turns.get(entry.turnId) === entry) turns.delete(entry.turnId);
  }

  /** Keep the successful turn snapshot across attempts; failed preparation remains retryable. */
  function preflight({ entry, alwaysLoaded }: { entry: Entry; alwaysLoaded: AlwaysLoadedSkillDraft | undefined }, _options = {}): Promise<string> {
    entry.preflight ??= entry.controller.prepare({ query: entry.context.query, loaded: entry.context.pinned,
      ...(alwaysLoaded === undefined ? {} : { alwaysLoaded: alwaysLoaded.pluginIds }),
      ...(entry.context.maxPromptArgBytes !== undefined && { maxPromptArgBytes: entry.context.maxPromptArgBytes }) })
      .catch(error => { entry.preflight = undefined; throw error; });
    return entry.preflight;
  }

  /** Fold a terminal attempt's late answer for this chat into the new turn, consuming it once. @complexity O(excluded). */
  function withLateAnswer({ context }: { context: AutomaticPluginRun }, lateAnswers: Map<string, ChatAgentPluginState>): AutomaticPluginRun {
    const lateAnswer = lateAnswers.get(chatKey(context));
    if (!lateAnswer) return context;
    lateAnswers.delete(chatKey(context));
    return { ...context, state: { ...lateAnswer, excluded: [...new Set([...context.state.excluded, ...lateAnswer.excluded])] } };
  }

  /** Attach a restarted attempt to its live turn's controller; refuses another principal, chat or turn.
   * @throws Error('Agent Plugin run is unavailable') on any identity mismatch. @complexity O(1). */
  function rejoin({ existing, runId, messageId, context, mode }: { existing: Entry; runId: string; messageId?: string; context: AutomaticPluginRun; mode: ChatAgentPlugins }, { runs }: { runs: Map<string, Entry> }): Entry {
    if (existing.context.principal.id !== context.principal.id || existing.context.conversationId !== context.conversationId || (messageId !== undefined && existing.turnId !== messageId)) throw new Error('Agent Plugin run is unavailable');
    existing.context = context;
    existing.mode = mode;
    existing.attempts.add(runId);
    runs.set(runId, existing);
    return existing;
  }

  type OfferLiveness = Parameters<ReturnType<typeof createAutomaticAgentPluginUse>['offer']>[0]['isAttemptLive'];
  const attemptKey = (scope: AgentPluginGuidanceAttempt) => JSON.stringify([scope.runId, scope.attempt, scope.principalId]);
function createPluginChoiceAsk({ deps, askAgentPluginChoice, context, abort }: Pick<ScopedRunState, 'deps' | 'askAgentPluginChoice'> & { context: AutomaticPluginRun; abort: AbortController }, { getEntry, approve }: { getEntry: () => Entry; approve: (revisionSeq: number) => void }): AutomaticAgentPluginPorts['ask'] {
  return async ({ matches }) => {
        const entry = getEntry();
        entry.pending = true;
        try {
          const preference = await deps.preferences.snapshot({ workspaceId: deps.workspaceId, principalId: context.principal.id });
          if (preference.mode !== 'ask') throw new ToolInputError({ message: deps.copy.preferenceBeforeAnswer });
          const answer = await askAgentPluginChoice({ principalId: context.principal.id,
            workspaceId: deps.workspaceId, conversationId: context.conversationId, preferenceRevisionSeq: preference.revisionSeq,
            selected: context.state.decision?.selected ?? [],
            // A retry can replace this attempt while the card is open; its receipt belongs to the
            // current transcript emitter, just like the later plugin-state publication below.
            emitSurface: async emission => {
              // Detached turns already hand late consent to the next turn below. A terminal
              // lifecycle refuses emissions; recording must not turn that valid consent into an error.
              if (emission.channel === 'user_message' && !entry.attempts.size) return;
              await entry.context.emitSurface(emission);
            }, signal: abort.signal, matches });
          if (answer.action !== 'skip') {
            const current = await deps.preferences.snapshot({ workspaceId: deps.workspaceId, principalId: context.principal.id });
            if (current.mode !== preference.mode || current.revisionSeq !== preference.revisionSeq) throw new ToolInputError({ message: deps.copy.preferenceAfterAnswer });
            approve(preference.revisionSeq);
          }
          return answer;
        } catch (error) {
          // Preflight callers keep the turn running after a failed choice. Preserve the domain's
          // person-facing refusal in the transcript; raw provider/filesystem errors stay private.
          if (error instanceof ToolInputError) await entry.context.emitSurface({ channel: 'text_delta', payload: { delta: `\n\n${error.message}\n\n` } });
          throw error;
        } finally { entry.pending = false; }
      };
}


/** The automatic resolver port: rechecks activation and trust on every read. Off plugins are read
 * only when Jini's explicit loader asks with `allowInactiveGuidance`; automatic delivery omits it,
 * so a plugin switched off after ranking is never inlined. Read-only setup guidance is not activation,
 * authorization or delivery. O(1) plus one resolver read.
 */
export function bindAutomaticGuidanceResolver<Layout extends Pick<AgentPluginWorkspaceLayout, 'packages' | 'root'>>(
  { workspaceLayout, resolveGuidance }: { workspaceLayout: Layout; resolveGuidance: (required: { pluginRefIds: readonly string[]; workspaceLayout: Layout }, optional: HostGuidanceOptions & Omit<Parameters<AutomaticAgentPluginPorts['resolve']>[0], 'pluginId'> & { deliveryMode: 'inject'; allowInactiveGuidance: boolean; alwaysLoadedOnly?: boolean }) => ReturnType<AutomaticAgentPluginPorts['resolve']> },
  options: HostGuidanceOptions = {},
): AutomaticAgentPluginPorts['resolve'] {
  return ({ pluginId, ...request }, { allowInactiveGuidance = false, ...selection } = {}) => resolveGuidance(
    { pluginRefIds: [pluginId], workspaceLayout },
    { ...options, ...request, ...selection, deliveryMode: 'inject', allowInactiveGuidance },
  );
}

type HostGuidanceOptions = Pick<AgentPluginGuidanceSelectionOptions, 'isEnabled' | 'useFirstDeclaredSkill'>;

  /** One logical turn's controller wired to the existing catalog, resolver, consent card and settings ports. */
  function createEntry({ mode, context, turnId, runId }: { mode: ChatAgentPlugins; context: AutomaticPluginRun; turnId: string; runId: string }, { deps, askAgentPluginChoice, lateAnswers }: Pick<ScopedRunState, 'deps' | 'askAgentPluginChoice' | 'lateAnswers'>): Entry {
    const abort = new AbortController();
    const maturities = new Map<string, PluginMaturity | undefined>();
    const resolve = deps.resolveForEntry({ workspaceId: deps.workspaceId });
    let approvedPreferenceRevisionSeq: number | undefined;
    let entry: Entry;
    const controller = deps.createAutomaticAgentPluginUse({ mode, state: deps.readChatAgentPluginState({ value: context.state }), ports: {
      formatPluginToolPointer: deps.formatPluginToolPointer,
      list: async () => {
        const candidates = await deps.list({});
        maturities.clear();
        for (const candidate of candidates) if (candidate.enabled) maturities.set(candidate.pluginId, candidate.maturity);
        return candidates;
      },
      rank: (input) => deps.rank({ query: input.query.slice(0, 16000), candidates: input.candidates, limit: input.limit }, { automatic: true }),
      resolve,
      ask: createPluginChoiceAsk({ deps, askAgentPluginChoice, context, abort }, { getEntry: () => entry, approve: revisionSeq => { approvedPreferenceRevisionSeq = revisionSeq; } }),
      saveAuto: () => deps.preferences.saveAuto({ workspaceId: deps.workspaceId, principalId: context.principal.id,
        ...(approvedPreferenceRevisionSeq !== undefined && { expectedRevisionSeq: approvedPreferenceRevisionSeq }) }),
      publish: async value => {
        if (abort.signal.aborted) return;
        if (!entry.attempts.size) lateAnswers.set(chatKey(context), value.state);
        await entry.context.publish({ conversationId: context.conversationId, ...value });
      },
    } });
    entry = { turnId, controller, context, abort, pending: false, attempts: new Set([runId]), maturities, offerIds: new Map(), mode, resolve, skillDrafts: new Map() };
    return entry;
  }
  // Existing per-plugin tools read their boot-time source, not the run's consent/exclusion owner.
  // This small id loader uses the SAME trusted pinned-ref resolver as the capability backstop.
  

function buildPluginGuidanceRegistration({ runs, turns, deps }: { runs: Map<string, Entry>; turns: Map<string, Entry>; deps: ScopedRunDeps }, _optional = {}) {
  return buildDomainRegistrations({
    domain: 'agent-plugin-guidance', catalogModule: deps.catalogModule,
    catalog: indexCatalogById({ catalog: deps.catalog }),
    metadata: deps.metadata,
    derivedRisk: deps.derivedRisk,
    handlers: { load_agent_plugin: context => loadPluginGuidance(context, { runs, turns, deps }) },
  })[0];
}



async function loadPluginGuidance({ input: raw, run, principal, signal }: Parameters<ToolHandler>[0], { runs, turns, deps }: { runs: Map<string, Entry>; turns: Map<string, Entry>; deps: ScopedRunDeps }) {
      const input = requireInputRecord({ input: raw });
      const pluginId = requireString({ input, key: 'pluginId' });
      if (Object.keys(input).some(key => !['pluginId', 'skill', 'file'].includes(key))) throw new ToolInputError({ message: 'Only pluginId, skill and file are accepted' });
      const skill = optionalString({ input, key: 'skill' });
      const file = optionalString({ input, key: 'file' });
      const entry = runs.get(run.id);
      if (!entry || entry.context.principal.id !== principal.id) throw new Error('Agent Plugin run is unavailable');
      const result = await entry.controller.load({ pluginId, signal, ...(skill === undefined ? {} : { skill }), ...(file === undefined ? {} : { file }) }).finally(() => releaseDetached(entry, turns));
      const notes = deps.copy.loadNotes({ pluginId });
      const maturity = entry.maturities.get(pluginId);
      return { pluginId, ...result, ...(maturity ? { maturity } : {}), ...(result.status !== 'loaded' ? { note: notes[result.status] } : {}) };
    }

  /** Bind an attempt to its logical turn; return its shared preflight note. Identity mismatches
   * throw before using consent. Settings/catalog effects stay in their existing ports.
   * @complexity O(1) ownership lookup plus the automatic-use owner's catalog work.
   */
  async function bind({ runId, messageId, context }: { runId: string; messageId?: string | undefined; context: AutomaticPluginRun }, state: ScopedRunState): Promise<Entry | undefined> {
    const { deps, askAgentPluginChoice, runs, turns, lateAnswers } = state;
    // core.interface definitions are in this existing boot chain, after the UI-tab definitions.
    await deps.siteTitleReady;
    const mode = await deps.preferences.mode({ workspaceId: deps.workspaceId, principalId: context.principal.id });
    if (context.signal.aborted) return undefined;
    // A restarted attempt still owns the same pending/answered question. Reuse the controller's
    // serialized preparation instead of rebuilding consent from the frozen request state.
    // Check after setup awaits so simultaneous starts cannot replace one another's controller.
    const turnId = messageId ?? runId;
    const existing = runs.get(runId) ?? turns.get(turnId);
    if (existing) return rejoin({ existing, runId, ...(messageId === undefined ? {} : { messageId }), context, mode }, { runs });
    const current = withLateAnswer({ context }, lateAnswers);
    const entry = createEntry({ mode, context: current, turnId, runId }, { deps, askAgentPluginChoice, lateAnswers });
    turns.set(turnId, entry);
    runs.set(runId, entry);
    // An Off event clears an earlier usage strip without reading the catalog or loading guidance.
    if (mode === 'off') {
      try { await current.publish({ conversationId: current.conversationId, state: current.state, plugins: [] }); }
      catch (error) { releaseDetached(entry, turns); throw error; }
    }
    return entry;
  }

  async function start({ runId, messageId, context }: { runId: string; messageId?: string; context: AutomaticPluginRun }, state: ScopedRunState): Promise<string> {
    const { turns } = state;
    const entry = await bind({ runId, messageId, context }, state);
    if (!entry) return '';
    try {
      const draft = readSkillDraft({ entry, runId, deps: state.deps });
      return await preflight({ entry, alwaysLoaded: draft ? await draft : undefined });
    }
    finally { releaseDetached(entry, turns); }
  }

  function readSkillDraft({ entry, runId, deps }: { entry: Entry; runId: string; deps: ScopedRunDeps }, _optional = {}): Promise<AlwaysLoadedSkillDraft | undefined> | undefined {
    // Open question: should Ask-mode consent ever allow an always-loaded skill in the system overlay?
    if (entry.mode !== 'auto' || deps.allowAlwaysLoaded === undefined) return undefined;
    const existing = entry.skillDrafts.get(runId);
    if (existing) return existing;
    const draft = prepareSkillDraft({ entry, deps });
    entry.skillDrafts.set(runId, draft);
    return draft;
  }

  function prepareSkillDraft({ entry, deps }: { entry: Entry; deps: ScopedRunDeps }, _optional = {}): Promise<AlwaysLoadedSkillDraft | undefined> {
    return orFallback({
      work: () => draftAlwaysLoadedSkills({ deps, context: entry.context, resolve: entry.resolve }),
      fallback: undefined, step: 'Prepare run-start plugin skills',
    });
  }

  /** Only the daemon's overlay delivery marks the selected full skills as loaded. */
  async function prepareAlwaysLoadedSkills({ runId }: { runId: string }, { runs, deps }: ScopedRunState) {
    const entry = runs.get(runId);
    if (!entry || deps.allowAlwaysLoaded === undefined) return undefined;
    // Preferences and workspace activation can change between preflight and launch.
    const mode = await deps.preferences.mode({ workspaceId: deps.workspaceId, principalId: entry.context.principal.id });
    const draft = mode === 'auto' ? await prepareSkillDraft({ entry, deps }) : undefined;
    if (runs.get(runId) !== entry || entry.context.signal.aborted) return undefined;
    return {
      text: draft?.text ?? '',
      markInlined: (_required: Record<string, never>, _optional = {}) => {
        if (runs.get(runId) === entry && !entry.context.signal.aborted) entry.controller.markInlinedSkills({ pluginIds: draft?.pluginIds ?? [] });
      },
    };
  }

  /** Draft guidance for one live attempt without recording delivery. Ownership (principal, chat,
   * turn) binds exactly as `start` does; the host owns the attempt scope, offer id and liveness.
   * The first successful offer id is cached per attempt, so a repeated offer cannot re-key a receipt;
   * a replacement attempt has another key and never inherits it. @complexity O(1) plus the owner's draft.
   */
  async function offer({ runId, messageId, context, scope, offerId, isAttemptLive }: { runId: string; messageId?: string | undefined; context: AutomaticPluginRun; scope: AgentPluginGuidanceAttempt; offerId: string; isAttemptLive: OfferLiveness }, state: ScopedRunState): Promise<AgentPluginGuidanceOffer> {
    const { turns } = state;
    if (scope.runId !== runId || scope.principalId !== context.principal.id) throw new Error('Agent Plugin run is unavailable');
    const entry = await bind({ runId, messageId, context }, state);
    if (!entry) throw new Error('Agent Plugin preparation was cancelled');
    const key = attemptKey(scope);
    try {
      const skillDraft = readSkillDraft({ entry, runId, deps: state.deps });
      const alwaysLoaded = skillDraft ? await skillDraft : undefined;
      const drafted = await entry.controller.offer({ scope, offerId: entry.offerIds.get(key) ?? offerId, isAttemptLive, input: {
        query: context.query, loaded: context.pinned, signal: context.signal,
        ...(alwaysLoaded === undefined ? {} : { alwaysLoaded: alwaysLoaded.pluginIds }),
      } });
      entry.offerIds.set(key, drafted.offerId);
      return drafted;
    } finally { releaseDetached(entry, turns); }
  }

  /** Record the delivered ids of this attempt's offer. Only a live alias of the same principal may
   * commit; Jini refuses a retired, replaced or older attempt and replays a same-choice receipt. */
  async function commit({ scope, offerId, deliveredIds }: { scope: AgentPluginGuidanceAttempt; offerId: string; deliveredIds: readonly string[] }, { signal }: { signal?: AbortSignal | undefined } = {}, { runs, turns }: ScopedRunState): Promise<{ readonly guidanceIds: readonly string[] }> {
    const entry = runs.get(scope.runId);
    if (!entry || entry.context.principal.id !== scope.principalId) throw new Error('Agent Plugin run is unavailable');
    try { return await entry.controller.commit({ scope, offerId, deliveredIds }, signal ? { signal } : {}); }
    finally { releaseDetached(entry, turns); }
  }

  async function prepareGuidance({ run, tool, signal }: Parameters<PrepareToolGuidance>[0], { runs, turns, deps }: ScopedRunState): Promise<string> {
    const entry = runs.get(run.id);
    if (!entry) return '';
    try { return await entry.controller.prepare({ ...(tool.metadata?.guidanceCapabilities ? { capabilities: tool.metadata.guidanceCapabilities } : {}), signal }); }
    catch (error) {
      const message = recordFailureCopy({
        error, operation: 'plugin.guidance', step: 'Prepare plugin guidance',
        message: 'Could not prepare plugin guidance. The tool call can proceed.',
      }, { reporter: deps.reporter });
      deps.warn(message);
      return '';
    }
    finally { releaseDetached(entry, turns); }
  }

  /** Dispose an attempt alias. Durable attempt replacement retains a pending exchange until its
   * answer/normal exchange expiry; explicit disposal aborts it. O(1), no persistent writes.
   */
  function forget({ runId }: { runId: string }, { preservePending = false } = {}, { runs, turns }: ScopedRunState): void {
    const entry = runs.get(runId);
    if (!entry) return;
    runs.delete(runId);
    entry.attempts.delete(runId);
    entry.skillDrafts.delete(runId);
    if (entry.attempts.size || (preservePending && entry.pending)) return;
    entry.abort.abort();
    if (turns.get(entry.turnId) === entry) turns.delete(entry.turnId);
  }
type ScopedRunState = { deps: ScopedRunDeps; askAgentPluginChoice: BoundConsent; runs: Map<string, Entry>;
  turns: Map<string, Entry>; lateAnswers: Map<string, ChatAgentPluginState> };
type ScopedPluginRuns = {
  start(input: Parameters<typeof start>[0], optional?: Record<string, never>): ReturnType<typeof start>;
  prepareAlwaysLoadedSkills(input: Parameters<typeof prepareAlwaysLoadedSkills>[0], optional?: Record<string, never>): ReturnType<typeof prepareAlwaysLoadedSkills>;
  offer(input: Parameters<typeof offer>[0], optional?: Record<string, never>): ReturnType<typeof offer>;
  commit(input: Parameters<typeof commit>[0], optional?: Parameters<typeof commit>[1]): ReturnType<typeof commit>;
  prepareGuidance: PrepareToolGuidance;
  loadRegistration: NonNullable<ReturnType<typeof buildPluginGuidanceRegistration>>;
  forget(input: Parameters<typeof forget>[0], optional?: Parameters<typeof forget>[1]): void;
  guidanceIds(input: { runId: string }, optional?: Record<string, never>): ReturnType<Entry['controller']['guidanceIds']>;
};

/** Logical-turn controllers share preflight and the actual authorized tool gate. Cleanup is explicit.
 * @returns start/forget, the read-only guidance loader and the tool preparation hook.
 * @complexity O(1) identity lookup; one controller per live turn, one late answer per chat.
 */
export function createScopedAutomaticPluginRuns(input: ScopedRunInput, _options = {}): ScopedPluginRuns {
  const { deps } = input;
  const turns = new Map<string, Entry>();
  const runs = new Map<string, Entry>();
  // A terminal attempt cannot publish its late answer. Hand it to the next turn in this chat.
  const lateAnswers = new Map<string, ChatAgentPluginState>();
  const state = { deps, askAgentPluginChoice: bindConsent(input), runs, turns, lateAnswers };
  const loadRegistration = buildPluginGuidanceRegistration({ runs, turns, deps });
  if (loadRegistration === undefined) throw new Error('Agent Plugin guidance has no load tool registration');
  return {
    start: (input: Parameters<typeof start>[0], _optional = {}) => start(input, state),
    prepareAlwaysLoadedSkills: (input: Parameters<typeof prepareAlwaysLoadedSkills>[0], _optional = {}) => prepareAlwaysLoadedSkills(input, state),
    offer: (input: Parameters<typeof offer>[0], _optional = {}) => offer(input, state),
    commit: (input: Parameters<typeof commit>[0], optional: Parameters<typeof commit>[1] = {}) => commit(input, optional, state),
    prepareGuidance: (input: Parameters<PrepareToolGuidance>[0]) => prepareGuidance(input, state),
    loadRegistration,
    forget: (input: Parameters<typeof forget>[0], optional: Parameters<typeof forget>[1] = {}) => forget(input, optional, state),
    guidanceIds: ({ runId }: { runId: string }, _optional = {}) => runs.get(runId)?.controller.guidanceIds({}) ?? [],
  };
}

export function createAutomaticPluginRuns({ deps, surfaces, askAgentPluginChoice }: { deps: AutomaticPluginDeps; surfaces: ChatDeleteSurfaceDeps; askAgentPluginChoice: AskAgentPluginChoice }, _options = {}): ScopedPluginRuns {
  return createScopedAutomaticPluginRuns({ deps: { ...deps, resolveForEntry: () => deps.resolve }, surfaces, askAgentPluginChoice });
}
