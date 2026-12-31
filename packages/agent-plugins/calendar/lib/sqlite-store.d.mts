import type { CalendarHostStore, CalendarSyncCore, SqliteCalendarCoreOptions, SqliteCalendarStoreOptions } from './types.js';

export declare function createSqliteCalendarStore(options: SqliteCalendarStoreOptions): Required<CalendarHostStore>;
/** The same rules as the store, synchronous: for a host that changes an event inside its own transaction. */
export declare function createSqliteCalendarCore(options: SqliteCalendarCoreOptions): CalendarSyncCore;
