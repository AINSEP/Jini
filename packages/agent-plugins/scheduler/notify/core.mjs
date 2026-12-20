const windowMs = 30_000;

function keyOf(routineId, at) {
  return `${routineId}:${at}`;
}

function channelTargets(ids, groups) {
  return new Set(ids.flatMap(id => groups[id] ?? [id]));
}

function noticeOf({ routine, run, text, severity, items }) {
  const slot = run.slotAt;
  return { key: slot == null ? run.id : keyOf(routine.id, slot),
    title: routine.name, body: text, severity, items,
    ...(run.catchUp && slot != null ? { dueAt: slot } : {}) };
}

async function deliverChannel(channel, notice) {
  const auth = await channel.authorization?.();
  if (auth === 'denied') return { denied: true };
  const state = await channel.list?.() ?? { delivered: [], pending: [] };
  return deliverWithState(channel, notice, state);
}

function deliverWithState(channel, notice, state) {
  // Delivered state is evidence. A pending local item can still be handed back before delivery.
  if (channel.capabilities.reportsDelivered && state.delivered.includes(notice.key)) return { deliveredBy: channel.id };
  if (channel.capabilities.remote && state.pending.includes(notice.key)) return { ref: notice.key };
  if (!channel.capabilities.deliverNow) return {};
  if (state.pending.includes(notice.key)) return handBackAndDeliver(channel, notice);
  return channel.deliver(notice);
}

async function handBackAndDeliver(channel, notice) {
  await channel.cancel?.([notice.key]);
  return channel.deliver(notice);
}

function aheadBudget(channel) {
  const budget = channel.capabilities.scheduleAhead.maxPending;
  return Math.max(0, budget - Math.min(4, Math.floor(budget / 8)));
}

function aheadNotices(rows, channel, groups, now, suspending) {
  const cutoff = !suspending && !channel.capabilities.remote && channel.capabilities.deliverNow ? now + windowMs : now;
  return rows.filter(row => row.at > cutoff && channelTargets(row.channels, groups).has(channel.id))
    .slice(0, aheadBudget(channel)).map(row => ({
      key: keyOf(row.routineId, row.at), routineId: row.routineId, title: row.title, body: row.body, severity: row.severity,
      at: row.at, timezone: row.timezone,
    }));
}

async function reconcileChannel(channel, rows, { groups, now, suspending, ledger }) {
  if (!channel.capabilities.scheduleAhead || !channel.capabilities.survivesAppClosed) return;
  if (await channel.authorization?.() === 'denied') return;
  const planned = aheadNotices(rows, channel, groups, now, suspending);
  const existing = await ledger.list(channel.id);
  const known = new Map(existing.map(row => [row.key, row]));
  const os = await channel.list?.();
  const pending = new Set(os?.pending ?? known.keys());
  const desired = new Set(planned.map(row => row.key));
  const stale = existing.filter(row => pending.has(row.key) && !desired.has(row.key)).map(row => row.key);
  const additions = planned.filter(row => !pending.has(row.key) || JSON.stringify(known.get(row.key)) !== JSON.stringify(row));
  if (stale.length) await channel.cancel(stale);
  if (additions.length) await channel.scheduleAhead(additions);
  await ledger.replace(channel.id, planned);
}

/** The ledger stores notice fingerprints across restarts and is scoped by the host. */
export function createNotificationRouter({ channels, scheduler, ledger, groups = { desktop: channels.filter(channel => !channel.capabilities.remote).map(channel => channel.id) }, now = Date.now, horizonMs = 604_800_000, timers, report = () => {} }) {
  let queue = Promise.resolve();
  let stopTimer;
  let stopped;
  function serialize(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }
  async function plan(suspending) {
    stopTimer?.();
    const time = now();
    const planned = await Promise.all(channels.map(async channel => {
      if (!channel.capabilities.scheduleAhead) return [];
      const handsBack = !suspending && !channel.capabilities.remote && channel.capabilities.deliverNow;
      const rows = await scheduler.upcoming({ horizonMs, limit: aheadBudget(channel),
        from: handsBack ? time + windowMs : time, matches: ids => channelTargets(ids, groups).has(channel.id) });
      await reconcileChannel(channel, rows, { groups, now: time, suspending, ledger });
      return rows;
    }));
    const rows = planned.flat().sort((a, b) => a.at - b.at);
    if (suspending || stopped || !timers) return;
    // Revisit at the first hand-back boundary and periodically refill after wake or a clock change.
    const next = rows.find(row => row.at > time + windowMs)?.at;
    const delayMs = Math.min(60_000, next == null ? Infinity : Math.max(1, next - time - windowMs));
    stopTimer = timers.schedule({ delayMs, callback: () => void refresh().catch(report) });
  }
  const refresh = () => serialize(() => plan(false));
  return {
    refresh,
    start() { stopped = false; return refresh(); },
    suspend() { stopped = true; return serialize(() => plan(true)); },
    async deliver(input) {
      return serialize(async () => {
        const targets = channelTargets(input.channels.length ? input.channels : ['desktop'], groups);
        const notice = noticeOf(input);
        const results = await Promise.all(channels.filter(channel => targets.has(channel.id)).map(channel => deliverChannel(channel, notice)));
        const deliveredBy = results.flatMap(result => result.deliveredBy ?? []);
        const refs = results.flatMap(result => result.ref ?? []);
        if (!refs.length && !deliveredBy.length) {
          throw Object.assign(new Error('NOTIFY_NO_CHANNEL: no configured notification channel could deliver this message'), { code: 'NOTIFY_NO_CHANNEL' });
        }
        return { ref: refs.join(',') || notice.key, ...(deliveredBy.length ? { deliveredBy: deliveredBy.join(',') } : {}) };
      });
    },
    async warnings() {
      const checks = await Promise.all(channels.map(async channel => {
        if (await channel.authorization?.() !== 'denied') return [];
        return [{ channel: channel.id, code: 'NOTIFY_PERMISSION_DENIED',
          message: channel.permissionText ?? `Notifications are disabled for ${channel.id}. Enable them in your notification settings.` }];
      }));
      return checks.flat();
    },
  };
}

export function createRemoteChannel({ id, send }) {
  return {
    id,
    capabilities: { deliverNow: true, scheduleAhead: false, survivesAppClosed: false, survivesReboot: false,
      reportsDelivered: false, remote: true, exactTiming: false },
    deliver: notice => send({ idempotencyKey: notice.key, notice }),
  };
}

export const createChatChannel = createRemoteChannel;
export const createEmailChannel = createRemoteChannel;
