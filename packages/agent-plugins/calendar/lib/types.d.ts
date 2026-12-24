export interface SqliteCalendarStoreOptions {
  db: Pick<import('node:sqlite').DatabaseSync, 'exec' | 'prepare'>;
  workspaceId: string;
  nowMs?: () => number;
  newId?: () => string;
  /** Told about each saved change, after it is saved. A failure goes to `report` and does not fail the save. */
  publish?: (change: CalendarChange) => void | Promise<void>;
  /** Told about subscriber failures and about saved events that could not be read. */
  report?: (error: unknown) => void;
}

export type CalendarChange =
  | { type: 'calendar.event.changed'; id: string; event: CalendarEvent }
  | { type: 'calendar.event.deleted'; id: string; etag: string };

export interface CalendarStore {
  listByRange(input: {
    start: string;
    end: string;
    timeZone?: string;
    signal?: AbortSignal;
    /** Called for each saved event that could not be read. The others are still returned. */
    onSkipped?: (event: { id: string }) => void;
  }): Promise<readonly CalendarEvent[]>;
  get(input: { id: string; signal?: AbortSignal }): Promise<CalendarEvent | undefined>;
  create(input: { event: CalendarEventInput; signal?: AbortSignal }): Promise<CalendarEvent>;
  update(input: {
    id: string;
    etag: string;
    event: CalendarEventPatch;
    signal?: AbortSignal;
  }): Promise<CalendarEvent>;
  addException(input: { id: string; etag: string; exception: CalendarException; signal?: AbortSignal }): Promise<CalendarEvent>;
  removeException(input: { id: string; etag: string; originalStart: string; signal?: AbortSignal }): Promise<CalendarEvent>;
  delete(input: { id: string; etag: string; signal?: AbortSignal }): Promise<CalendarTombstone | void>;
}

/** What createCalendarStore and createSqliteCalendarStore return. The added methods are for the host, not the assistant. */
export interface CalendarHostStore extends CalendarStore {
  delete(input: { id: string; etag: string; signal?: AbortSignal }): Promise<CalendarTombstone>;
  restore(input: { id: string; etag: string; signal?: AbortSignal }): Promise<CalendarEvent>;
  /** Removes an already deleted event for good. */
  purge(input: { id: string; etag: string; signal?: AbortSignal }): Promise<{ id: string }>;
  /** Saves events with their own ids, revisions and times. Publishes nothing. */
  importEvents(input: { events: readonly CalendarImportEvent[]; signal?: AbortSignal }): Promise<CalendarImportResult>;
}

export type SqliteCalendarCoreOptions = Omit<SqliteCalendarStoreOptions, 'newId' | 'publish'>;

/**
 * What createSqliteCalendarCore returns, for a host that changes an event inside its own synchronous
 * transaction. Refusals are thrown directly. Nothing is published: the host does that after its commit.
 */
export interface CalendarSyncCore {
  get(input: { id: string }): CalendarEvent | undefined;
  /** A deleted event that has not been purged. */
  tombstone(input: { id: string }): CalendarEvent | undefined;
  list(input: {
    start: string;
    end: string;
    timeZone?: string;
    /** Called for each saved event that could not be read. The others are still returned. */
    onSkipped?: (event: { id: string }) => void;
  }): readonly CalendarEvent[];
  remove(input: { id: string; etag: string }): CalendarTombstone;
  restore(input: { id: string; etag: string }): CalendarEvent;
  /** Removes an already deleted event for good. */
  purge(input: { id: string; etag: string }): { id: string };
}

/** The etag of a deleted event is what restore and purge take. */
export type CalendarTombstone = { id: string; etag: string; deletedAt: string };

export type CalendarImportEvent = Omit<CalendarEvent, 'createdAt'> & {
  createdAt?: string;
  deletedAt?: string | null;
};

export type CalendarImportResult = {
  imported: number;
  skipped: number;
  refused: number;
  reasons: readonly { index: number; id?: string; code: string; message: string }[];
};

export type CalendarEvent = CalendarEventFields & {
  id: string;
  etag: string;
  createdAt: string;
  updatedAt: string;
  recurrence?: CalendarRecurrence;
  exceptions?: readonly CalendarException[];
};

export type CalendarEventFields = {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  timeZone?: string;
  location?: string;
  notes?: string;
};

export type CalendarRecurrence = {
  timing: CalendarTiming;
  timeZone: string;
};

export type CalendarTiming =
  | { kind: 'once'; at: string }
  | { kind: 'cron'; expression: string }
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily' | 'weekdays'; time: string }
  | { kind: 'weekly'; time: string; weekday: number };

export type CalendarException =
  | { kind: 'cancelled'; originalStart: string }
  | ({ kind: 'moved'; originalStart: string; start: string; end: string } & Partial<CalendarEventFields>);

export interface CalendarEventSourceV1 {
  readonly id: string;
  list(input: {
    start: string;
    end: string;
    timeZone?: string;
    signal: AbortSignal;
  }): Promise<readonly CalendarSourceEvent[]>;
}

export type CalendarSourceEvent = {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  timeZone?: string;
  location?: string;
  notes?: string;
};

export type CalendarEventInput = Pick<CalendarEventFields, 'title' | 'start'> &
  Partial<Omit<CalendarEventFields, 'title' | 'start'>> &
  Pick<CalendarEvent, 'recurrence' | 'exceptions'>;
export type CalendarEventPatch = Partial<Omit<CalendarEventInput, 'recurrence'>> & {
  recurrence?: CalendarRecurrence | null;
};
export type CalendarSpan = Pick<CalendarEventFields, 'start' | 'end'>;
export type CalendarBounds = CalendarSpan & { timeZone?: string };
export type CalendarView = 'day' | 'week' | 'month' | 'list';

export type CalendarWeekStart = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface CalendarDisplayOptions {
  timeZone?: string;
  locale?: string;
  /** First column of the calendar week, from Sunday (0) to Saturday (6). Defaults to the locale. */
  weekStart?: CalendarWeekStart;
  /** Names in the view picker. Defaults to the locale's words for day, week and month, and "list". */
  viewLabels?: Partial<Record<CalendarView, string>>;
  /** Read-only events the host owns, for the visible range. Asked again on every navigation and refresh. */
  hostEvents?: (range: CalendarBounds) => CalendarHostEvent[] | Promise<CalendarHostEvent[]>;
  /** How long to wait for hostEvents before drawing without them. Defaults to 10000. */
  hostEventsTimeoutMs?: number;
  /** Called with the host event's id when a person opens it. */
  openHostEvent?: (id: string) => void;
}
export interface CalendarHostEvent {
  id: string;
  title: string;
  /** An ISO instant with an offset, or a civil date (YYYY-MM-DD) when allDay. */
  start: string;
  /** Exclusive end. Left out, the event stays on its start day. */
  end?: string;
  allDay?: boolean;
}
export type CalendarVisibleRange = CalendarBounds & { view: CalendarView };
export type CalendarPanelTab = 'details' | 'sources';
export type CalendarRead = Pick<CalendarStore, 'get' | 'listByRange'>;
export type CalendarRefusal = Error & { readonly code: string };
export type CalendarOccurrence = CalendarEvent & { originalStart?: string };
