import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createSqliteComputerAudit, createSqliteComputerSettings } from '../sqlite/index.js';

describe('SQLite audit', () => {
  it('keeps the newest 24 rows first and reads existing rows in place', () => {
    const db = new DatabaseSync(':memory:');
    const first = createSqliteComputerAudit(db);
    for (let index = 0; index < 25; index++) first.finish(first.start(`op${index}`, 'Notes'), 'completed', null);
    const rows = createSqliteComputerAudit(db).recent();
    expect(rows).toHaveLength(24);
    expect(rows[0]).toMatchObject({ operation: 'op24', app: 'Notes', status: 'completed', thumbnail: null });
  });

  it('marks a row left in flight by a previous process as interrupted', () => {
    const db = new DatabaseSync(':memory:');
    createSqliteComputerAudit(db).start('click', 'Notes');
    expect(createSqliteComputerAudit(db).recent()).toMatchObject([{ operation: 'click', status: 'interrupted' }]);
  });
});

describe('SQLite settings', () => {
  it('reads and overwrites the row stored under the host plugin key', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE computer_use_settings (plugin TEXT PRIMARY KEY, provider TEXT NOT NULL) STRICT');
    db.exec("INSERT INTO computer_use_settings VALUES ('computer-use', 'ui-tars')");
    const settings = createSqliteComputerSettings(db, 'computer-use');
    expect(settings.load()).toBe('ui-tars');
    settings.save('cua');
    expect(settings.load()).toBe('cua');
    expect(createSqliteComputerSettings(db, 'other').load()).toBeUndefined();
  });
});
