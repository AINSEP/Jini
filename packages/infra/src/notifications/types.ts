import type { DispatchResult, FencedOutboxPort, FencedOutboxStatus } from '../events/outbox/ports.js';

export const notificationSeverities = ['critical', 'high', 'normal', 'low'] as const;
export type NotificationSeverity = typeof notificationSeverities[number];

export interface NotificationEvent {
  id: string;
  name: string;
  at: number;
  title: string;
  body: string;
  severity: NotificationSeverity;
}

export interface QuietHours { start: string; end: string }

export interface NotificationPreferences<T extends string> {
  triggers: Record<T, boolean>;
  quietHours: QuietHours | null;
}

export type DeliveryStatus = FencedOutboxStatus;
export type NotificationEntry<E> = { event: E; readAt: number | null; status: DeliveryStatus; attempts: number };
type Scope = { channel: string };
type Page = Scope & { limit: number };

export interface NotificationStore<E extends NotificationEvent> {
  outbox: FencedOutboxPort<E>;
  purgeTerminal?(input: { before: number; dryRun?: boolean }): number;
  record(input: { event: E; channels: readonly string[]; now: number }): boolean;
  getPreferences(): NotificationPreferences<E['name']> | undefined;
  putPreferences(input: { preferences: NotificationPreferences<E['name']> }): void;
  list(input: Page): NotificationEntry<E>[];
  find(input: Scope & { id: string }): E | undefined;
  urgent(input: Page): { critical: number; high: number; events: E[] };
  unreadCount(input: Scope): number;
  markRead(input: Scope & { id?: string; at: number }): boolean;
  eventForDelivery(input: Scope & { deliveryId: string }): E | undefined;
  retry(input: Scope & { id: string; now: number }): boolean;
}

export interface NotificationChannel<E> {
  send(input: { deliveryId: string; event: E }): Promise<DispatchResult>;
}
