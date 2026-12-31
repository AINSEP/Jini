import type { createNotificationRouter } from './core.mjs';

type Channel = Parameters<typeof createNotificationRouter>[0]['channels'][number];
export declare function createMacOSChannel(options?: {
  request?: (operation: string, payload: string) => Promise<string>;
  appName?: string;
}): Required<Channel> & {
  id: 'macos';
  setLoginItem(enabled: boolean): Promise<unknown>;
};

export declare function isMacOSBackgroundLaunch(options: {
  app: { getLoginItemSettings(): { wasOpenedAtLogin?: boolean } };
  argv?: readonly string[];
}): boolean;

type Events<Name extends string, Listener> = {
  on(name: Name, listener: Listener): unknown;
  off(name: Name, listener: Listener): unknown;
};
export declare function bindMacOSNotificationLifecycle(options: {
  app: Events<'before-quit', (event: { preventDefault(): void }) => void> & { quit(): void };
  powerMonitor: Events<'suspend' | 'resume', () => void>;
  router: Pick<ReturnType<typeof createNotificationRouter>, 'start' | 'suspend'>;
  wakeRoutines?: () => unknown;
  report?: (error: unknown) => void;
}): () => void;
