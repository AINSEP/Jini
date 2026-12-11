// A savepoint lets hosts compose calendar setup inside their own migration transaction.
export function migrateCalendar({ db }) {
  db.exec('SAVEPOINT calendar_schema');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS calendar_migrations (version INTEGER PRIMARY KEY) STRICT');
    if (!db.prepare('SELECT 1 FROM calendar_migrations WHERE version = 1').get()) {
      db.exec(`
        CREATE TABLE calendar_events (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          start TEXT NOT NULL,
          end TEXT NOT NULL,
          all_day INTEGER NOT NULL CHECK (all_day IN (0, 1)),
          time_zone TEXT,
          location TEXT,
          notes TEXT,
          recurrence TEXT,
          exceptions TEXT,
          etag INTEGER NOT NULL CHECK (etag > 0),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
        CREATE INDEX calendar_events_range ON calendar_events (all_day, start, end);
        INSERT INTO calendar_migrations (version) VALUES (1);
      `);
    }
    db.exec('RELEASE calendar_schema');
  } catch (error) {
    db.exec('ROLLBACK TO calendar_schema; RELEASE calendar_schema');
    throw error;
  }
}
