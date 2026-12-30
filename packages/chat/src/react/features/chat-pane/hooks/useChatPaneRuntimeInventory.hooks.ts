import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useLatestOperation, type LatestOperation } from '../../../hooks/useLatestOperation.js';
import { agentAwaitsCatalog } from '../readiness.js';
import type { ChatPaneAgent, ChatPaneRuntimeAccess } from '../types.js';
import { exponentialBackoffMs } from '@jini-ai/core/primitives';

const EMPTY_AGENTS: readonly ChatPaneAgent[] = [];

/** Waits between inventory retries while `listAgents` keeps failing: quick at first (a daemon
 *  restart takes seconds), then every 30s for as long as the pane stays mounted. */
const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

// The native host serializes metadata for 29 definitions: version/help/auth checks and up to
// 15s per catalog can take minutes in a cold sweep. Include queue time and a final cache cooldown
// margin, then stop; extending backoff beyond 30s keeps this to ten default retries, not polling.
const PENDING_DISCOVERY_WINDOW_MS = 15 * 60_000;
const PENDING_DISCOVERY_RETRY_LIMIT = 10;
// A pending answer may come with a host cache deadline far beyond the next backoff step (a completed
// catalog's full lifetime). Retrying fresh past that deadline is cheap and bounded by the window, so
// a daemon restart is noticed within seconds instead of after the cache expires.
const CATALOG_RECHECK_MS = 5_000;
// How often a visible pane checks daemon health once it is known to be there. A host's health check may
// read the whole agent list, so this is deliberately slow; focus and visibility cover the person's return.
const HEALTH_POLL_MS = 60_000;
// While the daemon reads as offline, check this often so a restart is picked up quickly.
const OFFLINE_POLL_MS = 5_000;
// The slow fallback re-read, for a pane that stays in front and never regains focus: a newly installed
// agent still shows up without a reload.
const FALLBACK_REFRESH_MS = 5 * 60_000;
// Focus and visibility fire together and can flap; one read this recent already answers them.
const FOCUS_REFRESH_GAP_MS = 10_000;
// Browser timers coerce out-of-range delays to immediate or near-immediate timeouts.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

type InventoryLoad = { rescan?: boolean; fresh?: boolean };
type SettledInventory = { refreshAt: number };

export interface UseChatPaneRuntimeInventoryOptions {
  access?: ChatPaneRuntimeAccess;
  initialAgents?: readonly ChatPaneAgent[];
  pollIntervalMs?: number;
  /**
   * Failure backoff; pending discovery doubles the final step until its finite window ends.
   * Entries outside the browser timer range (1–2,147,483,647 ms) are ignored.
   * An empty schedule leaves manual Retry and reconnect available.
   */
  retryDelaysMs?: readonly number[];
}

export interface UseChatPaneRuntimeInventoryResult {
  agents: readonly ChatPaneAgent[];
  scanningAgents: boolean;
  /**
   * `listAgents` has not answered successfully yet and its last attempt failed — the host is
   * unreachable (typically a daemon restart), and may retry on backoff. Not "no usable CLI": that is
   * only known once a load RESOLVES.
   */
  connectingAgents: boolean;
  daemonOnline: boolean;
  /**
   * The pending-discovery window ended with an agent still awaiting its model catalog (discovery
   * pending, or the default model resolved against a different catalog fingerprint). Automatic
   * retries have stopped; focus, visibility, reconnect or `rescanAgents` try again. Clears with the
   * next answer in which no agent awaits its catalog.
   */
  catalogStalled: boolean;
  runtimeInventoryError: Error | null;
  rescanAgents: () => Promise<void>;
}

/**
 * Owns agent inventory, explicit rescans, and daemon-health polling while the
 * host supplies only the environment-specific I/O effects.
 *
 * Inventory and health are tracked as two independent operations: a slow `listAgents` must not
 * suppress a health tick that resolved after it, and vice versa.
 *
 * A REJECTED `listAgents` is "no answer yet", never a final empty inventory (2026-09-28: the
 * daemon restarting under an open pane left it on "No usable CLI is selected" until a hard
 * reload). Until the first successful answer the hook retries on a backoff, and immediately when
 * the daemon goes from offline to online, the window regains focus, or the tab becomes visible.
 * A RESOLVED list is an answer, including an empty one. Entries still awaiting their catalog
 * (discoveryPending or a launch-fingerprint mismatch, see `agentAwaitsCatalog`) retry within a finite
 * sweep window, honoring discovery cooldowns and capping full inventory lifetimes at five seconds. Those retries and every
 * offline-to-online transition after an answer ask the host for `{ fresh: true }` because a daemon
 * restart leaves a cached snapshot that no plain re-read would ever correct. When the window ends
 * with agents still awaiting, `catalogStalled` is exposed until a later answer clears it.
 *
 * Health polling runs only while the tab is visible (hidden tabs made no-op status calls every
 * `pollIntervalMs` forever), and never overlaps a status call still in flight. It runs every
 * `pollIntervalMs` (a minute by default), and every five seconds at most while the daemon is offline.
 * Once discovery settles, online ticks also pick up replaced or expired model lists without blocking
 * the picker. The inventory itself is re-read on open, on focus or becoming visible, when the host
 * passes a new `access`, after a daemon restart, and every five minutes as a fallback.
 *
 * @complexity Time: O(n) per inventory response; space: O(n) for the snapshot.
 */
export function useChatPaneRuntimeInventory({
  access,
  initialAgents = EMPTY_AGENTS,
  pollIntervalMs = HEALTH_POLL_MS,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
}: UseChatPaneRuntimeInventoryOptions): UseChatPaneRuntimeInventoryResult {
  const [agents, setAgents] = useState<readonly ChatPaneAgent[]>(initialAgents);
  // Seeded from `access` at mount, not `false`: the load effect below only flips this to `true`
  // once it runs, which is after the first paint. Starting at `false` when `access` is already
  // defined at mount painted one frame where the inventory was neither loaded nor marked as
  // loading — indistinguishable from "detection finished, nothing usable" to any consumer keyed
  // off this flag, which is exactly the frame `ChatPane`'s "No usable CLI" banner flashed on.
  const [scanningAgents, setScanningAgents] = useState(() => access !== undefined);
  const [connectingAgents, setConnectingAgents] = useState(false);
  const [runtimeInventoryError, setRuntimeInventoryError] = useState<Error | null>(null);
  const [catalogStalled, setCatalogStalled] = useState(false);
  const inventory = useLatestOperation({});
  const retry = useInventoryRetry(retryDelaysMs);
  // Only a settled list can be refreshed by health ticks. In-flight reads and pending
  // discovery own their own schedule, including the stop at the end of the retry window.
  const settled = useRef<SettledInventory | null>(null);
  const reads = useRef({ startedAt: 0, inFlight: 0 });

  useEffect(() => {
    if (access !== undefined) return;
    inventory.supersede();
    retry.reset();
    setAgents(initialAgents);
    setScanningAgents(false);
    setConnectingAgents(false);
    setCatalogStalled(false);
    setRuntimeInventoryError(null);
  }, [access, initialAgents, inventory, retry]);

  const loadAgents = useCallback(async ({ rescan, fresh }: InventoryLoad): Promise<void> => {
    if (!access) return;
    const previous = settled.current;
    settled.current = null;
    retry.cancel();
    const retryPending = retry.hasPendingWindow();
    if (rescan) retry.restart();
    setScanningAgents(Boolean(rescan) || !retry.hasAnswer());
    setRuntimeInventoryError(null);
    reads.current.startedAt = Date.now();
    reads.current.inFlight += 1;
    await inventory.run({ body: async (token) => {
      const nextAgents = await (rescan ? access.rescanAgents() : fresh ? access.listAgents({ fresh: true }) : access.listAgents());
      token.ensureCurrent();
      const pending = nextAgents.some(agentAwaitsCatalog);
      const refreshAt = access.getAgentsRefreshAt?.();
      // Without a host deadline there is no cheap staleness signal; Rescan stays the manual path.
      if (!pending && refreshAt !== undefined) settled.current = { refreshAt };
      retry.answered({ pending });
      const retrying = pending && scheduleCatalogRetry(retry, refreshAt, nextAgents,
        () => void loadAgents({ fresh: true }));
      const stalled = pending && !retrying;
      retry.setStalled(stalled);
      setCatalogStalled(stalled);
      setAgents([...nextAgents]);
      setConnectingAgents(false);
      setScanningAgents(false);
    }, onError: (error) => {
      // A failed load after a good answer keeps that inventory on screen. Before one there is no
      // last-good to keep: clear to empty, report "connecting", and try again on the backoff.
      if (!retry.hasAnswer()) {
        setAgents([]);
        setConnectingAgents(true);
        retry.schedule(() => void loadAgents({}));
      } else if (fresh || (rescan && retryPending)) {
        // Root: a failed manual Rescan cancelled the only timer able to finish a pending catalog.
        // A failed fresh re-read keeps the last-good inventory; keep trying until the window ends.
        const retrying = retry.schedule(() => void loadAgents({ fresh: true }), {
          pending: true, nextRefreshAt: access.getAgentsRefreshAt?.() ?? Date.now(),
        });
        retry.setStalled(!retrying);
        setCatalogStalled(!retrying);
      } else {
        settled.current = previous;
      }
      setRuntimeInventoryError(error);
      setScanningAgents(false);
    } }).finally(() => { reads.current.inFlight -= 1; });
  }, [access, inventory, retry]);

  const { refreshIfOlderThan, reloadIfUnansweredOrStalled } = useInventoryReloads({ retry, reads, loadAgents });

  const { daemonOnline, health, refreshStatus } = useInventoryHealth({ access, retry, settled, loadAgents, refreshIfOlderThan });

  useInventoryLifecycle({ access, pollIntervalMs, retry, inventory, health, loadAgents, refreshStatus });

  useReloadOnFocus({ access, refreshStatus, reload: reloadIfUnansweredOrStalled });

  const rescanAgents = useCallback(() => loadAgents({ rescan: true }), [loadAgents]);

  return {
    agents,
    scanningAgents,
    connectingAgents,
    daemonOnline,
    catalogStalled,
    runtimeInventoryError,
    rescanAgents,
  };
}

// Pending retries go past any host cache: a cached snapshot is what is stuck.
// A successful but pending answer needs a fresh read even if the host cache lasts longer.
// The timer distinguishes that cache lifetime from an active discovery cooldown.
function scheduleCatalogRetry(retry: InventoryRetry, refreshAt: number | undefined, agents: readonly ChatPaneAgent[], reload: () => void): boolean {
  const now = Date.now();
  const nextRefreshAt = refreshAt ?? now;
  // Root: a mismatched catalog could inherit a full 15-minute cache lifetime before its first fresh read.
  // Only a successful answer may bypass that cache deadline; failure cooldowns and the hard stop stay intact.
  // A later successful snapshot can renew its TTL past the original sweep deadline.
  const fullInventoryLifetime = nextRefreshAt - now >= PENDING_DISCOVERY_WINDOW_MS;
  const discoveryPending = agents.some(agent => agent.discoveryPending);
  // If the host is actively discovering models, its short deadline is a deliberate cooldown.
  const capCacheDelay = fullInventoryLifetime || !discoveryPending;
  return retry.schedule(reload, {
    pending: true, nextRefreshAt: capCacheDelay ? Math.min(nextRefreshAt, now + CATALOG_RECHECK_MS) : nextRefreshAt,
  });
}

/**
 * Why it exists: the "should this trigger re-read now?" rules for health ticks and focus, kept out of
 * `useChatPaneRuntimeInventory` so that hook stays under the function-size ratchet.
 */
function useInventoryReloads({ retry, reads, loadAgents }: {
  retry: InventoryRetry;
  reads: { readonly current: { startedAt: number; inFlight: number } };
  loadAgents: (input: InventoryLoad) => Promise<void>;
}, _options = {}) {
  /** Re-reads an answered, idle inventory once the last read is at least `maxAgeMs` old. A pending
   *  discovery window keeps its own schedule. */
  const refreshIfOlderThan = useCallback((maxAgeMs: number): void => {
    const { startedAt, inFlight } = reads.current;
    if (!retry.hasAnswer() || retry.hasPendingWindow() || inFlight > 0) return;
    if (Date.now() - startedAt < maxAgeMs) return;
    void loadAgents({ fresh: true });
  }, [loadAgents, retry]);

  /** A fresh attempt now, with the backoff restarted — only while nothing has answered yet. */
  const reloadIfUnanswered = useCallback((): void => {
    if (retry.hasAnswer()) return;
    retry.restart();
    void loadAgents({});
  }, [loadAgents, retry]);

  /** Focus/visibility: an unanswered load retries as before; a stalled catalog retries once, fresh;
   *  an answered one is re-read so an agent installed meanwhile appears. */
  const reloadIfUnansweredOrStalled = useCallback((): void => {
    if (retry.isStalled()) {
      // No restart: the window stays spent, so this is one fresh attempt, not a new sweep.
      void loadAgents({ fresh: true });
      return;
    }
    reloadIfUnanswered();
    refreshIfOlderThan(FOCUS_REFRESH_GAP_MS);
  }, [loadAgents, refreshIfOlderThan, reloadIfUnanswered, retry]);

  return { refreshIfOlderThan, reloadIfUnansweredOrStalled };
}

/** Health and inventory have independent lifetimes. A slow inventory read must not block health checks. */
function useInventoryHealth({ access, retry, settled, loadAgents, refreshIfOlderThan }: {
  access: ChatPaneRuntimeAccess | undefined;
  retry: InventoryRetry;
  settled: { readonly current: SettledInventory | null };
  loadAgents: (input: InventoryLoad) => Promise<void>;
  refreshIfOlderThan: (maxAgeMs: number) => void;
}, _options = {}) {
  const [daemonOnline, setDaemonOnline] = useState(false);
  const health = useLatestOperation({});
  const refreshStatus = useCallback(async (): Promise<void> => {
    if (!access) return;
    await health.run({ body: async (token) => {
      const online = await access.daemonOnline();
      token.ensureCurrent();
      setDaemonOnline(online);
      const previous = retry.observeOnline(online);
      if (!online || previous === null) return;
      if (!previous) {
        // The daemon came back: a prior answer predates the restart, so reload past any host cache.
        retry.restart();
        void loadAgents({ fresh: retry.hasAnswer() });
        return;
      }
      const refreshAt = access.getAgentsRefreshAt?.();
      if (settled.current && refreshAt !== undefined) {
        // A different unexpired deadline means another view replaced the shared snapshot.
        const due = refreshAt <= Date.now();
        if (due || refreshAt !== settled.current.refreshAt) {
          void loadAgents({ fresh: due });
          return;
        }
      }
      refreshIfOlderThan(FALLBACK_REFRESH_MS);
    }, onError: () => {
      retry.observeOnline(false);
      setDaemonOnline(false);
    } });
  }, [access, health, loadAgents, refreshIfOlderThan, retry, settled]);
  return { daemonOnline, health, refreshStatus };
}

/**
 * Why it exists: keeps the mount/unmount lifecycle (first load, visible-only health polling, cleanup)
 * out of `useChatPaneRuntimeInventory` so that hook stays under the function-size ratchet.
 */
function useInventoryLifecycle({ access, pollIntervalMs, retry, inventory, health, loadAgents, refreshStatus }: {
  access: ChatPaneRuntimeAccess | undefined;
  pollIntervalMs: number;
  retry: InventoryRetry;
  inventory: LatestOperation;
  health: LatestOperation;
  loadAgents: (input: InventoryLoad) => Promise<void>;
  refreshStatus: () => Promise<void>;
}): void {
  useEffect(() => {
    if (!access) return undefined;
    retry.reset();
    void loadAgents({});
    // Health polls only while the tab is visible: a hidden tab stops its timer, and showing it
    // again checks once at once and restarts the interval. A tick is skipped while the previous
    // status call is still out, so a slow host never piles up requests.
    let timer: number | undefined;
    let statusInFlight = false;
    const pollStatus = (): void => {
      if (statusInFlight) return;
      statusInFlight = true;
      void refreshStatus().finally(() => {
        statusInFlight = false;
      });
    };
    // The timer ticks at the offline cadence and skips ticks while the daemon is there.
    const tickMs = Math.min(pollIntervalMs, OFFLINE_POLL_MS);
    const ticksPerPoll = Math.ceil(pollIntervalMs / tickMs);
    let ticks = 0;
    const tick = (): void => {
      ticks += 1;
      if (ticks < ticksPerPoll && !retry.isOffline()) return;
      ticks = 0;
      pollStatus();
    };
    const startPolling = (): void => {
      if (timer === undefined) timer = window.setInterval(tick, tickMs);
    };
    const stopPolling = (): void => {
      window.clearInterval(timer);
      timer = undefined;
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') {
        stopPolling();
        return;
      }
      pollStatus();
      startPolling();
    };
    pollStatus();
    if (document.visibilityState === 'visible') startPolling();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stopPolling();
      retry.cancel();
      inventory.supersede();
      health.supersede();
    };
  }, [access, health, inventory, loadAgents, pollIntervalMs, refreshStatus, retry]);
}

/**
 * Why it exists: the focus/visibility reload listeners are their own concern, split out of
 * `useChatPaneRuntimeInventory` to keep that hook under the function-size ratchet.
 */
function useReloadOnFocus({ access, refreshStatus, reload }: {
  access: ChatPaneRuntimeAccess | undefined;
  refreshStatus: () => Promise<void>;
  reload: () => void;
}): void {
  useEffect(() => {
    if (!access) return undefined;
    // The status check on becoming visible belongs to the polling effect above; this one only
    // retries an unanswered inventory load (and, on focus, checks status too).
    const onFocus = (): void => {
      if (document.visibilityState === 'hidden') return;
      void refreshStatus();
      reload();
    };
    const onVisible = (): void => {
      if (document.visibilityState === 'hidden') return;
      reload();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [access, refreshStatus, reload]);
}

interface InventoryRetry {
  /** Whether any inventory load has succeeded since the last {@link InventoryRetry.reset}. */
  hasAnswer(): boolean;
  /** Records an answer, preserving the pending-discovery budget until discovery completes. */
  answered(input: { pending: boolean }): void;
  /** True while a discovery window exists, including after it stalled. */
  hasPendingWindow(): boolean;
  /** Advances backoff; unanswered failures repeat the last step, pending discovery stops at its budget.
   *  `capCacheDelay` is for a successful pending answer whose host cache deadline may exceed the next
   *  backoff step: the read is fresh anyway, so its cache delay is capped inside the window.
   *  The caller computes that cap only for stale inventory lifetimes before passing the deadline. */
  schedule(attempt: () => void, options?: { pending?: boolean; nextRefreshAt?: number }): boolean;
  /** Whether the last answer left agents awaiting a catalog with no retry left to schedule. */
  isStalled(): boolean;
  setStalled(stalled: boolean): void;
  /** Drops a pending retry without touching the backoff step. */
  cancel(): void;
  /** Drops a pending retry and restarts the backoff at its first step. */
  restart(): void;
  /** Forgets everything — for a new `access`, whose answers the old ones say nothing about. */
  reset(): void;
  /** Records a health result and returns the previous one, null on the first check. */
  observeOnline(online: boolean): boolean | null;
  /** True once a health check has read the daemon as offline and none has read it online since. */
  isOffline(): boolean;
}

/**
 * The retry bookkeeping `useChatPaneRuntimeInventory` needs, in refs so none of it re-renders:
 * whether an answer has arrived, the retry timer, separate failure/discovery steps, a finite
 * discovery deadline, and the last health result (`null` until the first health response).
 */
function useInventoryRetry(delaysMs: readonly number[]): InventoryRetry {
  const answeredRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);
  const stepRef = useRef(0);
  const pendingStepRef = useRef(0);
  const pendingDeadlineRef = useRef<number | undefined>(undefined);
  const lastOnlineRef = useRef<boolean | null>(null);
  const stalledRef = useRef(false);
  const validDelays = useMemo(() => delaysMs.filter(isRetryDelay), [delaysMs]);
  const delaysRef = useRef(validDelays);
  delaysRef.current = validDelays;
  const [retry] = useState<InventoryRetry>(() => {
    const cancel = (): void => {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    };
    const restart = (): void => {
      cancel();
      stepRef.current = 0;
      pendingStepRef.current = 0;
      pendingDeadlineRef.current = undefined;
    };
    const schedulePending = (attempt: () => void, nextRefreshAt: number): boolean => {
      const now = Date.now();
      pendingDeadlineRef.current ??= now + PENDING_DISCOVERY_WINDOW_MS;
      const delay = pendingRetryDelayMs({
        delaysMs: delaysRef.current, step: pendingStepRef.current, now, deadline: pendingDeadlineRef.current, nextRefreshAt,
      });
      if (delay === null) return false;
      pendingStepRef.current += 1;
      timerRef.current = window.setTimeout(attempt, delay);
      return true;
    };
    return {
      hasAnswer: () => answeredRef.current,
      answered: ({ pending }) => {
        answeredRef.current = true;
        if (!pending) restart();
      },
      hasPendingWindow: () => pendingDeadlineRef.current !== undefined,
      schedule: (attempt, { pending = false, nextRefreshAt = 0 } = {}) => {
        cancel();
        if (pending) return schedulePending(attempt, nextRefreshAt);
        const delays = delaysRef.current;
        const delay = delays[Math.min(stepRef.current, delays.length - 1)];
        // An empty schedule disables automatic backoff, including before the first answer.
        if (delay === undefined) return false;
        stepRef.current += 1;
        timerRef.current = window.setTimeout(attempt, delay);
        return true;
      },
      isStalled: () => stalledRef.current,
      setStalled: (stalled) => { stalledRef.current = stalled; },
      cancel,
      restart,
      reset: () => {
        restart();
        stalledRef.current = false;
        answeredRef.current = false;
        lastOnlineRef.current = null;
      },
      isOffline: () => lastOnlineRef.current === false,
      observeOnline: (online) => {
        const previous = lastOnlineRef.current;
        lastOnlineRef.current = online;
        return previous;
      },
    };
  });
  return retry;
}

function isRetryDelay(delay: number): boolean {
  return Number.isFinite(delay) && delay >= 1 && delay <= MAX_TIMEOUT_MS;
}

/**
 * The wait before the next pending-discovery retry: the backoff step (doubling the final step once
 * the list runs out), pushed out to the host cache's next eligible refresh, capped at the window.
 *
 * @param input.delaysMs - Failure backoff steps; empty means no pending retries at all.
 * @param input.step - Pending retries already made in this discovery window.
 * @param input.now - Current epoch ms.
 * @param input.deadline - Epoch ms the finite discovery window closes.
 * @param input.nextRefreshAt - Earliest epoch ms the host cache can refresh.
 * @returns Milliseconds to wait, or `null` when the retry budget or window is spent.
 * @complexity O(1).
 */
function pendingRetryDelayMs({ delaysMs, step, now, deadline, nextRefreshAt }: {
  delaysMs: readonly number[];
  step: number;
  now: number;
  deadline: number;
  nextRefreshAt: number;
}): number | null {
  const lastDelay = delaysMs[delaysMs.length - 1];
  if (lastDelay === undefined || step >= PENDING_DISCOVERY_RETRY_LIMIT || now >= deadline) return null;
  const delay = delaysMs[step] ?? exponentialBackoffMs({ baseMs: lastDelay, step: step - delaysMs.length + 1 });
  const refreshAt = Math.max(nextRefreshAt, Math.min(now + delay, deadline));
  return refreshAt > deadline ? null : refreshAt - now;
}
