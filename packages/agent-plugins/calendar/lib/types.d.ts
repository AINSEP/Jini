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

type WorkspaceRange = CalendarBounds & { signal?: AbortSignal };
type WorkspaceAvailability = { range: CalendarBounds; complete: boolean };

/** What createCalendarStore and createSqliteCalendarStore return. The added methods are for the host, not the assistant. */
export interface CalendarHostStore extends CalendarStore {
  /** Sorted by instant. An incomplete read cannot establish that a time is free. */
  listOccurrences?(input: WorkspaceRange): Promise<{ events: CalendarOccurrence[]; complete: boolean }>;
  freeBusy?(input: WorkspaceRange): Promise<WorkspaceAvailability & { busy: CalendarSpan[]; free: CalendarSpan[] }>;
  findTime?(input: WorkspaceRange & { durationMinutes: number; limit?: number }): Promise<WorkspaceAvailability & { slots: CalendarSpan[] }>;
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
  readonly label?: string;
  get?(input: { id: string; signal: AbortSignal }): Promise<CalendarSourceEvent | null>;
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
  /** An optional item kind, separate from the provider's source ID. */
  kindId?: string;
  start: string;
  end?: string;
  label?: string;
  /** Same-site absolute path to the record. */
  href?: string;
  allDay: boolean;
  timeZone?: string;
  location?: string;
  notes?: string;
};

export type CalendarEventInput = Pick<CalendarEventFields, 'title' | 'start'> &
  Partial<Omit<CalendarEventFields, 'title' | 'start'>> &
  Pick<CalendarEvent, 'recurrence' | 'exceptions'>;
/** In an update, null removes the saved value. */
export type CalendarEventPatch = Partial<Omit<CalendarEventInput, 'recurrence' | 'timeZone' | 'location' | 'notes'>> & {
  recurrence?: CalendarRecurrence | null;
  timeZone?: string | null;
  location?: string | null;
  notes?: string | null;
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
  /** Host translation for view keys without an explicit label. Return undefined to use the locale default. */
  translateView?: (view: CalendarView) => string | undefined;
  /**
   * Replacements for any text on the page, by the keys of `ui/copy.mjs`. English and Spanish are built
   * in and picked by the language of `locale`. Keys that take a value are functions.
   */
  messages?: Readonly<Record<string, string | ((value: never) => string)>>;
  /** Starting view. Defaults to the root element's `data-view`, then "month". */
  view?: CalendarView;
  /** Starting date (YYYY-MM-DD). Defaults to today. */
  date?: string;
  /** Selected once the first range has loaded, so a link can open an event. */
  selection?: CalendarSelection;
  /** Called when the view, date, visible range or selection changes, so a host can keep the place. */
  onChange?: (state: CalendarPageState) => void;
  /** Extra attributes for a control or card. Asked for each of them at every draw. */
  attributes?: (part: CalendarPagePart) => Record<string, string> | undefined;
  /** Feeds a person can show or hide. "workspace" names the calendar's own events. */
  sources?: CalendarSource[];
  /** Ids of the sources that start hidden; `onChange` reports the current ones to save. */
  hiddenSources?: string[];
  /** Item kinds managed by the host independently of source visibility. */
  kinds?: CalendarItemKind[];
  /** Ids of the item kinds that start hidden; `onChange` reports the current ones to save. */
  hiddenKinds?: string[];
  /** Assigns a kind ID to an occurrence on the workspace calendar. Unclassified items stay visible. */
  classifyWorkspaceEvent?: (event: CalendarOccurrence) => string | undefined;
  /** Read-only events the host owns, for the visible range. Asked again on every navigation and refresh. */
  hostEvents?: (range: CalendarBounds) => CalendarHostEvent[] | Promise<CalendarHostEvent[]>;
  /** How long to wait for hostEvents before drawing without them. Defaults to 10000. */
  hostEventsTimeoutMs?: number;
  /** Called with the host event's id when a person opens it, or presses its action in the panel. */
  openHostEvent?: (id: string) => void;
  /**
   * Called when a movable host event is dragged. `start` is in the form of the event's own start. The
   * event stays in place until the returned promise settles, then `hostEvents` is asked again. Reject
   * with an error to say why it was not moved.
   */
  moveHostEvent?: (id: string, change: { start: string }) => void | Promise<void>;
}
export interface CalendarHostEvent {
  id: string;
  title: string;
  /** The id of this item's entry in `kinds`, independent of its source. */
  kindId?: string;
  /** An ISO instant with an offset, or a civil date (YYYY-MM-DD) when allDay. */
  start: string;
  /** Exclusive end. Left out, the event stays on its start day. */
  end?: string;
  allDay?: boolean;
  /** Can be dragged, when `moveHostEvent` is set. Give `openHostEvent` too, as the way to move it by keyboard. */
  movable?: boolean;
  /** Text shown in the panel. An item with `details`, `note` or `actionLabel` opens there first. */
  details?: string;
  /** A short remark shown above the details, such as "Runs every hour". */
  note?: string;
  /** Label of the panel button that calls `openHostEvent`. Defaults to "Open". */
  actionLabel?: string;
  /** The id of this item's entry in `sources`. */
  source?: string;
}
export type CalendarSelection = { eventId: string; originalStart?: string | undefined } | { hostId: string };
export interface CalendarSource {
  id: string;
  name: string;
  /** A CSS colour. */
  color?: string;
}
export type CalendarSourceVisibility = CalendarSource & { visible: boolean };
export interface CalendarSourcePreferences {
  get(options: { signal?: AbortSignal }): Promise<CalendarSourceVisibility[]>;
  /** Atomically save one source and return current preferences. Return undefined for an unknown source. */
  setVisible(options: { sourceId: string; visible: boolean; signal?: AbortSignal }): Promise<CalendarSourceVisibility[] | undefined>;
}
export interface CalendarItemKind {
  id: string;
  name: string;
  /** A CSS colour the host can display with the kind. */
  color: string;
}
export type CalendarKindVisibility = CalendarItemKind & { visible: boolean };
export interface CalendarKindPreferences {
  get(options: { signal?: AbortSignal }): Promise<CalendarKindVisibility[]>;
  /** Atomically save one kind and return current preferences. Return undefined for an unknown kind. */
  setVisible(options: { kindId: string; visible: boolean; signal?: AbortSignal }): Promise<CalendarKindVisibility[] | undefined>;
}
export interface CalendarPageState {
  hiddenSources: string[];
  hiddenKinds: string[];
  view: CalendarView;
  date: string;
  range: CalendarBounds;
  selection?: CalendarSelection;
}
export interface CalendarPagePart {
  /** The control's action, such as "prev", "today", "new", "select" or "host"; "view" for the picker. */
  control: string;
  /** The day, on a control that stands for one. */
  date?: string;
  /** The event's id, on a card. */
  id?: string;
  selected: boolean;
}
export type CalendarPageCommand =
  | { action: 'set_view'; view: CalendarView }
  | { action: 'go_to_date'; date: string }
  | { action: 'previous' | 'next' | 'today' }
  | { action: 'select_event'; eventId: string; originalStart?: string }
  | { action: 'select_host_item'; hostId: string; sourceId?: string }
  | { action: 'set_source_visible'; sourceId: string; visible: boolean };

/** Relay a command to the authorized mounted page. Resolve true only after its drawing. */
export type CalendarPageCommandPort = (options: {
  command: CalendarPageCommand;
  signal?: AbortSignal | undefined;
}) => Promise<boolean>;

/** Read the latest drawn state of the authorized page. Return undefined when it is closed. */
export type CalendarPageStatePort = (options: {
  signal?: AbortSignal | undefined;
}) => CalendarPageState | undefined | Promise<CalendarPageState | undefined>;

/** Returned by `mountCalendar`. Requests resolve to true once drawn, or false if not taken. */
export interface CalendarPageController {
  executePageCommand: CalendarPageCommandPort;
  ready: Promise<unknown>;
  refresh(): Promise<unknown>;
  destroy(): void;
  state(): CalendarPageState;
  setView(view: CalendarView): Promise<boolean>;
  goTo(date: string): Promise<boolean>;
  previous(): Promise<boolean>;
  next(): Promise<boolean>;
  today(): Promise<boolean>;
  setSourceVisible(id: string, visible: boolean): Promise<boolean>;
  setKindVisible(id: string, visible: boolean): Promise<boolean>;
  /** Selects a shown event, or clears the selection when called with nothing. */
  select(selection?: CalendarSelection): Promise<boolean>;
}
export type CalendarVisibleRange = CalendarBounds & { view: CalendarView };
export type CalendarPanelTab = 'details' | 'sources';
export type CalendarRead = Pick<CalendarStore, 'get' | 'listByRange'>;
export type CalendarRefusal = Error & { readonly code: string };
export type CalendarOccurrence = CalendarEvent & { originalStart?: string };
