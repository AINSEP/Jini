export type NoticeSeverity = 'low' | 'normal' | 'high' | 'critical';

export interface Notice {
  key: string;
  title: string;
  body: string;
  severity: NoticeSeverity;
  deepLink?: string;
  items?: { title: string; url?: string }[];
  dueAt?: number;
}

export interface AheadNotice extends Notice {
  at: number;
  timezone: string;
}

export interface NotificationChannel {
  id: string;
  capabilities: {
    deliverNow: boolean;
    scheduleAhead: false | { maxPending: number };
    survivesAppClosed: boolean;
    survivesReboot: boolean;
    reportsDelivered: boolean;
    remote: boolean;
    exactTiming: boolean;
  };
  authorization?(): Promise<'granted' | 'denied' | 'not-determined'>;
  deliver(notice: Notice): Promise<{ ref: string }>;
  scheduleAhead?(items: AheadNotice[]): Promise<void>;
  cancel?(keys: string[]): Promise<void>;
  list?(): Promise<{ pending: string[]; delivered: string[] }>;
}
