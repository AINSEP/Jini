// A savepoint lets hosts compose calendar setup inside their own migration transaction.
export function migrateCalendar({ db }) {
  db.exec('SAVEPOINT calendar_schema');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS agent_plugin_calendar_migrations (version INTEGER PRIMARY KEY) STRICT');
    if (!db.prepare('SELECT 1 FROM agent_plugin_calendar_migrations WHERE version = 1').get()) {
      db.exec(`
        CREATE TABLE agent_plugin_calendar_events (
          workspace_id TEXT NOT NULL,
          id TEXT NOT NULL,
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
          updated_at TEXT NOT NULL,
          PRIMARY KEY (workspace_id, id)
        ) STRICT;
        CREATE INDEX agent_plugin_calendar_events_range ON agent_plugin_calendar_events (workspace_id, all_day, start, end);
        INSERT INTO agent_plugin_calendar_migrations (version) VALUES (1);
      `);
    }
    // Existing events remain live because the added tombstone column defaults to NULL.
    if (!db.prepare('SELECT 1 FROM agent_plugin_calendar_migrations WHERE version = 2').get()) {
      db.exec(`
        ALTER TABLE agent_plugin_calendar_events ADD COLUMN deleted_at TEXT;
        INSERT INTO agent_plugin_calendar_migrations (version) VALUES (2);
      `);
    }
    db.exec('RELEASE calendar_schema');
  } catch (error) {
    db.exec('ROLLBACK TO calendar_schema; RELEASE calendar_schema');
    throw error;
  }
}
