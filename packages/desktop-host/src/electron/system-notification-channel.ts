/**
 * The system-notification channel for `createDesktopNotifications` in `@jini-ai/infra/notifications`.
 * It matches that package's channel port structurally, so this package needs no dependency on it.
 * The host binds Electron's `Notification` to {@link ElectronNotificationPort}.
 */

export interface ElectronNotificationLike {
  on({ event, listener }: { event: 'click' | 'close'; listener: () => void }): void;
  /** Electron reports a notification the system refused to show here, not from `show()`. */
  on({ event, listener }: { event: 'failed'; listener: (args: { error: string }) => void }): void;
  show(): void;
}

export interface ElectronNotificationPort {
  isSupported(): boolean;
  create({ title, body }: { title: string; body: string }): ElectronNotificationLike;
}

export interface NotificationFocusWindow {
  isDestroyed(): boolean;
  isMinimized?(): boolean;
  restore?(): void;
  show(): void;
  focus(): void;
}

export interface SystemNotificationChannelPorts {
  notifications: ElectronNotificationPort;
  /** Returns the window to bring forward, creating one if the user has closed it. */
  resolveWindow(): NotificationFocusWindow | undefined | Promise<NotificationFocusWindow | undefined>;
  /**
   * Opens the page for a clicked notification. Only the delivery id is passed: the host looks the
   * event up (`eventForDelivery`) and decides where to go, so no URL in the data is opened directly.
   */
  onClick({ deliveryId }: { deliveryId: string }): void | Promise<void>;
  reportError({ deliveryId, error }: { deliveryId: string; error: unknown }): void;
}

function bringForward(window: NotificationFocusWindow | undefined): void {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized?.()) window.restore?.();
  window.show();
  window.focus();
}

/** `maxRetained` bounds the references held: macOS may never send `close` for a notification left in Notification Center. */
export function createSystemNotificationChannel(ports: SystemNotificationChannelPorts, { maxRetained = 100 }: { maxRetained?: number } = {}) {
  // Electron drops a garbage-collected Notification's listeners, so a later click would do nothing.
  const retained = new Set<ElectronNotificationLike>();

  async function open(deliveryId: string): Promise<void> {
    try {
      bringForward(await ports.resolveWindow());
      await ports.onClick({ deliveryId });
    } catch (error) {
      ports.reportError({ deliveryId, error });
    }
  }

  return {
    async send({ deliveryId, event }: { deliveryId: string; event: { title: string; body: string } }): Promise<{ kind: 'delivered' | 'permanent-failure' }> {
      if (!ports.notifications.isSupported()) return { kind: 'permanent-failure' };
      const notification = ports.notifications.create({ title: event.title, body: event.body });
      const release = () => { retained.delete(notification); };
      notification.on({ event: 'click', listener: () => { release(); void open(deliveryId); } });
      notification.on({ event: 'close', listener: release });
      notification.on({ event: 'failed', listener: ({ error }) => { release(); ports.reportError({ deliveryId, error }); } });
      retained.add(notification);
      // A Set iterates in insertion order, so the first entry is the oldest.
      if (retained.size > maxRetained) retained.delete(retained.values().next().value!);
      notification.show();
      return { kind: 'delivered' };
    },
    /** Notifications still waiting for a click or close. */
    retainedCount: (): number => retained.size,
  };
}
