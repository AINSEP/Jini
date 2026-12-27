import { describe, expect, it } from 'vitest';
import { sqliteQueryLabel, sqliteStatementShape } from '../sqlite-query-label.js';

const tables = ['x', 'other'];

describe('sqliteQueryLabel', () => {
  it.each([
    ['SELECT * FROM x', 'select', 'x'],
    ['select * from "x" where id = ?', 'select', 'x'],
    ['SELECT * FROM `x`', 'select', 'x'],
    ['SELECT * FROM [x]', 'select', 'x'],
    ['SELECT * FROM main."x"', 'select', 'x'],
    ['insert into "main"."x" ("a") values (?)', 'insert', 'x'],
    ['UPDATE OR IGNORE main.x SET a = 1', 'update', 'x'],
    ['DELETE FROM "x" WHERE a IN (SELECT a FROM other)', 'delete', 'x'],
    ['SELECT (SELECT COUNT(*) FROM other) FROM x', 'select', 'x'],
    ['SELECT * FROM (SELECT * FROM x)', 'select', 'x'],
    ['with "a"("id") as (select id from other) select * from x', 'select', 'x'],
    ['WITH RECURSIVE a AS MATERIALIZED (SELECT 1 FROM other), b AS (SELECT 2) UPDATE x SET n = 1', 'update', 'x'],
    ["-- FROM other\n/* FROM other */ SELECT 'FROM other' FROM x", 'select', 'x'],
    ['SELECT * FROM unlisted', 'select', undefined],
    ['PRAGMA table_info(x)', 'statement', undefined],
    ['', 'statement', undefined],
  ])('labels %j', (source, operation, table) => {
    expect(sqliteQueryLabel({ source, tables })).toStrictEqual(table === undefined ? { operation } : { operation, table });
  });
});

it('groups binds and literal values while distinguishing quoted SQL columns', () => {
  const statement = 'select "id" from "notes" where "item_id" = ?';
  expect(sqliteStatementShape(statement)).toBe(
    sqliteStatementShape(' SELECT "id" FROM "notes" WHERE "item_id" = 42; -- comment'),
  );
  expect(sqliteStatementShape(statement)).not.toBe(
    sqliteStatementShape('select "id" from "notes" where "author_id" = ?'),
  );
});
