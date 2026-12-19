import { processFencedOutbox, type DispatchResult, type OutboxWorkerArgs } from '@jini-ai/infra/events/outbox';
import type { NotificationEvent, NotificationPreferences, NotificationStore, QuietHours } from './sqlite.js';

export { createNotificationMigrations, notificationOutboxTable } from './migrations.js';
export { createSqliteNotificationStore, notificationSeverities, type DeliveryStatus, type NotificationEntry,
  type NotificationEvent, type NotificationPreferences, type NotificationSeverity, type NotificationStore, type QuietHours } from './sqlite.js';

type Services<E extends NotificationEvent> = Pick<OutboxWorkerArgs<E>, 'clock' | 'scheduler' | 'random' | 'logger'>;
export interface NotificationChannel<E> {
  send(input: { deliveryId: string; event: E }): Promise<DispatchResult>;
}

type Ports<E extends NotificationEvent> = Services<E> & {
  store: NotificationStore<E>;
  defaults: NotificationPreferences<E['name']>;
  channels: ReadonlyMap<string, NotificationChannel<E>>;
  localMinute(input: { at: number }): number;
  explicit?(event: E): boolean;
  eligible(input: { event: E; channel: string; at: number }): boolean;
};

function minuteOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

function isQuiet(hours: QuietHours | null, minute: number): boolean {
  if (!hours) return false;
  const start = minuteOf(hours.start);
  const end = minuteOf(hours.end);
  // An overnight window crosses two calendar dates.
  return start <= end ? minute >= start && minute < end : minute >= start || minute < end;
}

function allowed(name: string, triggers: Readonly<Partial<Record<string, boolean>>>): boolean {
  return Object.hasOwn(triggers, name) && triggers[name] === true;
}

function bindDrain<E extends NotificationEvent>(ports: Ports<E>, preferences: () => NotificationPreferences<E['name']>) {
  return async ({ channel }: { channel: string }) => {
    const transport = ports.channels.get(channel);
    if (!transport) throw new Error('This notification channel is unavailable.');
    const { outbox } = ports.store;
    const now = () => ports.clock.nowMs();
    let recovered = 0;
    const count = await processFencedOutbox({
      ...ports, scope: channel, outbox: {
        // Let expired claims recover during quiet hours without claiming fresh work.
        recoverExpired: async input => { recovered = await outbox.recoverExpired(input); return recovered; },
        claimReady: async input => isQuiet(preferences().quietHours, ports.localMinute({ at: now() }))
          ? [] : outbox.claimReady(input),
        beginDispatch: input => outbox.beginDispatch(input),
        complete: input => outbox.complete(input),
      },
      authorize: async ({ claim }) => (ports.explicit?.(claim.event) || allowed(claim.event.name, preferences().triggers))
        && ports.eligible({ event: claim.event, channel, at: now() }),
      dispatch: ({ claim }) => transport.send({ deliveryId: claim.id, event: claim.event }),
    }, { batchSize: 1, deliveryTimeoutMs: 8_000, claimLeaseMs: 120_000 });
    return count + recovered;
  };
}

export function createDesktopNotifications<E extends NotificationEvent>(ports: Ports<E>) {
  const { store, clock, channels, defaults } = ports;
  const preferences = () => {
    const saved = store.getPreferences();
    return saved ? { ...saved, triggers: { ...defaults.triggers, ...saved.triggers } } : defaults;
  };
  return {
    preferences,
    savePreferences: store.putPreferences,
    enqueue: ({ event, channels: selected }: { event: E; channels?: readonly string[] }) => {
      const explicit = ports.explicit?.(event) === true;
      // User-requested notifications can bypass trigger settings and target host-defined scopes.
      if (!explicit && !allowed(event.name, preferences().triggers)) return false;
      const targets = explicit && selected ? selected : [...channels.keys()].filter(channel => !selected || selected.includes(channel));
      if (selected && !targets.length) return false;
      return store.record({ event, channels: [...new Set(targets)], now: clock.nowMs() });
    },
    drain: bindDrain(ports, preferences),
    inbox: ({ channel, limit }: { channel: string; limit: number }) => ({
      entries: store.list({ channel, limit }),
      unread: store.unreadCount({ channel }),
    }),
    markRead: (input: { channel: string; id?: string }) => store.markRead({ ...input, at: clock.nowMs() }),
    find: store.find,
    urgent: store.urgent,
    eventForDelivery: store.eventForDelivery,
    retry: (input: { channel: string; id: string }) => store.retry({ ...input, now: clock.nowMs() }),
  };
}
