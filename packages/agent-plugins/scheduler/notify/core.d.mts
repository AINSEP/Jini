type MaybePromise<T> = T | Promise<T>;
type Notice = {
  key: string;
  title: string;
  body: string;
  severity?: string;
  items?: readonly unknown[];
  dueAt?: number;
};
type Occurrence = Pick<Notice, 'title' | 'body' | 'severity'> & {
  routineId: string;
  at: number;
  timezone?: string;
  channels: string[];
};
type Planned = Omit<Occurrence, 'channels'> & { key: string };
type Receipt = { ref?: string; deliveredBy?: string };
type Channel = {
  id: string;
  permissionText?: string;
  capabilities: {
    deliverNow: boolean;
    scheduleAhead: false | { maxPending: number };
    reportsDelivered: boolean;
    remote: boolean;
    survivesAppClosed: boolean;
    survivesReboot: boolean;
    exactTiming: boolean;
  };
  authorization?(): MaybePromise<string>;
  list?(): MaybePromise<{ delivered: string[]; pending: string[] }>;
  cancel?(keys: string[]): MaybePromise<unknown>;
  scheduleAhead?(items: Planned[]): MaybePromise<void>;
  deliver(notice: Notice): MaybePromise<Receipt>;
};

export declare function createNotificationRouter(options: {
  channels: readonly Channel[];
  groups?: Record<string, readonly string[]>;
  scheduler: {
    upcoming(input: {
      horizonMs: number; limit: number; from: number; matches(ids: string[]): boolean;
    }): MaybePromise<Occurrence[]>;
  };
  ledger: {
    list(id: string): MaybePromise<Planned[]>;
    replace(id: string, rows: Planned[]): MaybePromise<unknown>;
  };
  now?: () => number;
  horizonMs?: number;
  timers?: { schedule(input: { delayMs: number; callback: () => void }): () => void };
  report?: (error: unknown) => void;
}): {
  start(): Promise<void>;
  refresh(): Promise<void>;
  suspend(): Promise<void>;
  deliver(input: {
    routine: { id: string; name: string };
    run: { id: string; slotAt?: number | null; catchUp?: boolean };
    channels: readonly string[];
    text: string;
    severity?: string;
    items?: readonly unknown[];
  }): Promise<{ ref: string; deliveredBy?: string }>;
  warnings(): Promise<{ channel: string; code: 'NOTIFY_PERMISSION_DENIED'; message: string }[]>;
};

export declare function createRemoteChannel<T extends MaybePromise<Receipt>>(options: {
  id: string;
  send(input: { idempotencyKey: string; notice: Notice }): T;
}): {
  id: string;
  capabilities: Channel['capabilities'] & { remote: true; scheduleAhead: false };
  deliver(notice: Notice): T;
};
export declare const createChatChannel: typeof createRemoteChannel;
export declare const createEmailChannel: typeof createRemoteChannel;
