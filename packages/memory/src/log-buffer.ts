import { EventEmitter } from 'node:events';

const MAX_RECORDS = 20;

/** A per-log buffer and deferred events. Listener failures cannot interrupt log operations. */
export function createLogBuffer<RecordType extends object, LogEvent extends object>(
  { eventName }: { eventName: 'attempt' | 'verify' },
  optional: { defer?: (required: { callback: () => void }) => void } = {},
) {
  const defer = optional.defer ?? (({ callback }: { callback: () => void }) => { setImmediate(callback); });
  const records: RecordType[] = [];
  const events = new EventEmitter();
  events.setMaxListeners(64);
  return {
    events,
    records,
    emit(record: LogEvent): void {
      defer({ callback: () => {
        try {
          events.emit(eventName, { ...record });
        } catch {
          // Isolate throwing listeners.
        }
      } });
    },
    pushNewest(record: RecordType): void {
      records.unshift(record);
      if (records.length > MAX_RECORDS) records.length = MAX_RECORDS;
    },
  };
}
