import { createHash } from 'node:crypto';
import { canonicalJson } from '@jini-ai/core/records';
import type { MemoryToolLesson } from '@jini-ai/core/contracts/memory';
import { runMemoryMigrations } from './schema.js';
import type { MemorySqliteDb } from './sqlite.js';
import { invalid } from './validation.js';

const DAY = 86_400_000;
const FOLLOWUP_WINDOW = 15 * 60_000;
const MAX_PENDING = 256;

type Shape = { readonly hash: string; readonly correctCall: Record<string, string> };
type Pending = { readonly problem: string; readonly at: number; readonly count: number };
type LessonRow = Omit<MemoryToolLesson, 'correctCall'> & { readonly key: number; readonly callJson: string };

function record(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

function schemaValue(value: unknown): string {
  const type = record(value).type;
  return typeof type === 'string' && ['string', 'number', 'integer', 'array', 'object', 'boolean', 'null'].includes(type)
    ? type : 'value';
}

function inputShape(schema: unknown): Shape {
  const data = record(schema);
  const props = record(data.properties);
  const required = new Set(Array.isArray(data.required) ? data.required : []);
  const shape = Object.keys(props).sort().filter(key => /^[a-z_][\w-]{0,63}$/iu.test(key)).map(key => ({
    key, type: schemaValue(props[key]), required: required.has(key),
  }));
  // Hash the published input schema, never a caller's arguments or raw failure text.
  const hash = createHash('sha256').update(canonicalJson({ value: data })).digest('hex');
  return { hash, correctCall: Object.fromEntries(shape.filter(part => part.required)
    .map(part => [part.key, `<${part.type}>`])) };
}

function normalizedError(error: unknown): string | null {
  const values = record(error);
  const text = [typeof error === 'string' ? error : '', values.code, values.message].filter(part => typeof part === 'string').join(' ').slice(0, 2048);
  if (/tim(?:e[-_ ]?out|ed out)|rate.?limit|too many requests|\b429\b|offline|unavailable|outage|network|sign.?in|authenticat|unauthoriz|auth[_ -]required|credential|\b(?:401|403|502|503|504)\b/u.test(text.toLowerCase())) return null;
  if (/required|missing[_ ](?:argument|field|parameter)/iu.test(text)) return 'missing-required-input';
  if (/wrong.?type|type.mismatch|must be (?:an? |one of)|expected (?:a |an |string|number|boolean|array)/iu.test(text)) return 'incorrect-input-type';
  if (/conflict|already exists|stale version/iu.test(text)) return 'conflicting-input';
  if (/invalid|validation|unexpected (?:argument|field|key)|unrecognized/iu.test(text)) return 'invalid-input';
  return null;
}

function toolId(name: string): string {
  if (!/^[a-z][\w.:-]{0,127}$/iu.test(name)) return invalid('A lesson needs a valid tool identifier.');
  return name;
}

function lessonFrom(row: LessonRow): MemoryToolLesson {
  const { key: _key, callJson, ...lesson } = row;
  return { ...lesson, correctCall: JSON.parse(callJson) as Record<string, string> };
}

const SELECT = `SELECT lesson_key AS key, tool_name AS toolName, problem, correct_call AS callJson,
  times_seen AS timesSeen, times_shown AS timesShown, times_helped AS timesHelped, last_seen_at AS lastSeenAt
  FROM mem_tool_lessons`;

export function createMemoryLessons(db: MemorySqliteDb, { now = Date.now } = {}) {
  runMemoryMigrations(db, [{
    id: 4,
    run(connection) {
      connection.exec(`CREATE TABLE mem_tool_lessons (
        lesson_key INTEGER PRIMARY KEY,
        tool_name TEXT NOT NULL,
        shape_hash TEXT NOT NULL,
        problem TEXT NOT NULL,
        correct_call TEXT NOT NULL,
        times_seen INTEGER NOT NULL,
        times_shown INTEGER NOT NULL DEFAULT 0,
        times_helped INTEGER NOT NULL DEFAULT 0,
        last_seen_at INTEGER NOT NULL,
        missing_since INTEGER,
        UNIQUE(tool_name, shape_hash, problem)
      ) STRICT;
      CREATE INDEX mem_tool_lessons_seen ON mem_tool_lessons(last_seen_at);`);
    },
  }]);
  const pending = new Map<string, Pending>();
  const lookup = db.prepare<[string, string, string], LessonRow>(
    `${SELECT} WHERE tool_name = ? AND shape_hash = ? AND problem = ?`,
  );
  const list = db.prepare<[string, string], LessonRow>(
    `${SELECT} WHERE tool_name = ? AND shape_hash = ? ORDER BY times_helped DESC, last_seen_at DESC, lesson_key LIMIT 3`,
  );
  const add = db.prepare<[string, string, string, string, number, number, number]>(`
    INSERT INTO mem_tool_lessons(tool_name, shape_hash, problem, correct_call, times_seen, times_helped, last_seen_at)
    VALUES(?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tool_name, shape_hash, problem) DO UPDATE SET
      times_seen = times_seen + excluded.times_seen, times_helped = times_helped + excluded.times_helped,
      correct_call = excluded.correct_call, last_seen_at = excluded.last_seen_at, missing_since = NULL
  `);
  const show = db.prepare<[number]>('UPDATE mem_tool_lessons SET times_shown = times_shown + 1 WHERE lesson_key = ?');

  function shown(row: LessonRow): MemoryToolLesson {
    show.run(row.key);
    return lessonFrom({ ...row, timesShown: row.timesShown + 1 });
  }

  function recent(key: string, at: number): Pending | undefined {
    const previous = pending.get(key);
    return previous && at - previous.at <= FOLLOWUP_WINDOW ? previous : undefined;
  }

  function remember(key: string, entry: Pending): void {
    pending.delete(key);
    pending.set(key, entry);
    if (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value!);
  }

  function failure(name: string, schema: unknown, error: unknown): MemoryToolLesson | null {
    const problem = normalizedError(error);
    if (!problem) return null;
    const tool = toolId(name);
    const shape = inputShape(schema);
    const at = now();
    const key = `${tool}:${shape.hash}:${problem}`;
    const previous = recent(key, at);
    const known = lookup.get(tool, shape.hash, problem);
    if (previous || known) {
      add.run(tool, shape.hash, problem, JSON.stringify(shape.correctCall), known ? 1 : 2, 0, at);
    }
    remember(key, { problem, at, count: known || previous ? 0 : 1 });
    const lesson = lookup.get(tool, shape.hash, problem);
    return lesson ? shown(lesson) : null;
  }

  return {
    lessonForToolFailure: (name: string, schema: unknown, error: unknown) =>
      db.transaction(() => failure(name, schema, error)).immediate(),
    lookupToolLessons(name: string, schema: unknown): MemoryToolLesson[] {
      return db.transaction(() => list.all(toolId(name), inputShape(schema).hash).map(shown)).immediate();
    },
    recordToolCorrection(name: string, schema: unknown, previousError: unknown): void {
      const problem = normalizedError(previousError);
      if (!problem) return;
      const tool = toolId(name);
      const shape = inputShape(schema);
      const key = `${tool}:${shape.hash}:${problem}`;
      const failed = recent(key, now());
      if (!failed) return;
      add.run(tool, shape.hash, problem, JSON.stringify(shape.correctCall), failed.count, 1, failed.at);
      pending.delete(key);
    },
    tidy(toolSchema?: (name: string) => unknown, retentionDays = 60, missingDays = 7): number {
      return tidyLessons(db, toolSchema, now(), retentionDays * DAY, missingDays * DAY);
    },
  };
}

function tidyLessons(db: MemorySqliteDb, toolSchema: ((name: string) => unknown) | undefined, now: number, retention: number, grace: number): number {
  if (!toolSchema) return Number(db.prepare<[number]>('DELETE FROM mem_tool_lessons WHERE last_seen_at <= ?').run(now - retention).changes);
  return db.transaction(() => {
    const rows = db.prepare<[], { key: number; name: string; shape: string; missing: number | null; seen: number }>(
      'SELECT lesson_key AS key, tool_name AS name, shape_hash AS shape, missing_since AS missing, last_seen_at AS seen FROM mem_tool_lessons',
    ).all();
    const remove = db.prepare<[number]>('DELETE FROM mem_tool_lessons WHERE lesson_key = ?');
    const mark = db.prepare<[number | null, number]>('UPDATE mem_tool_lessons SET missing_since = ? WHERE lesson_key = ?');
    let removed = 0;
    for (const row of rows) {
      const schema = toolSchema(row.name);
      if (row.seen <= now - retention || (schema !== undefined && inputShape(schema).hash !== row.shape)) {
        removed += Number(remove.run(row.key).changes);
      } else if (schema === undefined && row.missing !== null && row.missing <= now - grace) {
        removed += Number(remove.run(row.key).changes);
      } else {
        mark.run(schema === undefined ? row.missing ?? now : null, row.key);
      }
    }
    return removed;
  }).immediate();
}

export type MemoryLessons = ReturnType<typeof createMemoryLessons>;
