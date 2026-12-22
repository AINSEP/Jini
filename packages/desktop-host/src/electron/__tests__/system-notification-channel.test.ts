import { describe, expect, it, vi } from 'vitest';

import { createSystemNotificationChannel } from '../system-notification-channel.js';

type Listener = (args: { error: string }) => void;

function fakeNotifications({ supported = true }: { supported?: boolean } = {}) {
  const made: Array<{ title: string; body: string; shown: boolean; emit: (event: string, error?: string) => void }> = [];
  return {
    made,
    isSupported: () => supported,
    create({ title, body }: { title: string; body: string }) {
      const listeners = new Map<string, Listener>();
      const record = { title, body, shown: false, emit: (event: string, error = '') => listeners.get(event)?.({ error }) };
      made.push(record);
      return {
        on: ({ event, listener }: { event: string; listener: Listener }) => { listeners.set(event, listener); },
        show: () => { record.shown = true; },
      };
    },
  };
}

function fakeWindow({ destroyed = false, minimized = false }: { destroyed?: boolean; minimized?: boolean } = {}) {
  return { isDestroyed: () => destroyed, isMinimized: () => minimized, restore: vi.fn(), show: vi.fn(), focus: vi.fn() };
}

const event = { title: 'Done', body: 'Your export is ready', url: 'https://example.test/never-open' };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup({ supported, window = fakeWindow() }: { supported?: boolean; window?: ReturnType<typeof fakeWindow> | undefined } = {}) {
  const notifications = fakeNotifications(supported === undefined ? {} : { supported });
  const onClick = vi.fn();
  const reportError = vi.fn();
  const channel = createSystemNotificationChannel({ notifications, resolveWindow: () => window, onClick, reportError });
  return { notifications, onClick, reportError, channel, window };
}

describe('createSystemNotificationChannel', () => {
  it('shows the event title and body and holds the notification until it closes', async () => {
    const { notifications, channel } = setup();
    await expect(channel.send({ deliveryId: 'd1', event })).resolves.toEqual({ kind: 'delivered' });
    expect(notifications.made[0]).toMatchObject({ title: 'Done', body: 'Your export is ready', shown: true });
    expect(channel.retainedCount()).toBe(1);
    notifications.made[0]!.emit('close');
    expect(channel.retainedCount()).toBe(0);
  });

  it('holds at most the cap, dropping the oldest first', async () => {
    const notifications = fakeNotifications();
    const channel = createSystemNotificationChannel({ notifications, resolveWindow: () => undefined, onClick: vi.fn(), reportError: vi.fn() });
    for (let index = 0; index < 101; index += 1) await channel.send({ deliveryId: `d${index}`, event });
    expect(channel.retainedCount()).toBe(100);
    // The oldest is no longer held, so closing it changes nothing; the next oldest still is.
    notifications.made[0]!.emit('close');
    expect(channel.retainedCount()).toBe(100);
    notifications.made[1]!.emit('close');
    expect(channel.retainedCount()).toBe(99);
  });

  it('focuses the window and passes only the delivery id on click', async () => {
    const window = fakeWindow({ minimized: true });
    const { notifications, onClick, channel } = setup({ window });
    await channel.send({ deliveryId: 'd1', event });
    notifications.made[0]!.emit('click');
    await flush();
    expect(window.restore).toHaveBeenCalledOnce();
    expect(window.focus).toHaveBeenCalledOnce();
    expect(onClick).toHaveBeenCalledWith({ deliveryId: 'd1' });
    expect(channel.retainedCount()).toBe(0);
  });

  it('still calls onClick without touching a destroyed window', async () => {
    const window = fakeWindow({ destroyed: true });
    const { notifications, onClick, reportError, channel } = setup({ window });
    await channel.send({ deliveryId: 'd1', event });
    notifications.made[0]!.emit('click');
    await flush();
    expect(window.focus).not.toHaveBeenCalled();
    expect(onClick).toHaveBeenCalledWith({ deliveryId: 'd1' });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('reports a permanent failure where the system has no notifications', async () => {
    const { notifications, channel } = setup({ supported: false });
    await expect(channel.send({ deliveryId: 'd1', event })).resolves.toEqual({ kind: 'permanent-failure' });
    expect(notifications.made).toHaveLength(0);
  });

  it('reports a failed notification and a failing click handler with their own errors', async () => {
    const { notifications, onClick, reportError, channel } = setup();
    await channel.send({ deliveryId: 'd1', event });
    notifications.made[0]!.emit('failed', 'no permission');
    expect(reportError).toHaveBeenCalledWith({ deliveryId: 'd1', error: 'no permission' });
    expect(channel.retainedCount()).toBe(0);

    const boom = new Error('page missing');
    onClick.mockRejectedValueOnce(boom);
    await channel.send({ deliveryId: 'd2', event });
    notifications.made[1]!.emit('click');
    await flush();
    expect(reportError).toHaveBeenCalledWith({ deliveryId: 'd2', error: boom });
  });
});
