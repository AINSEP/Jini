import { expect, it } from 'vitest';
import { createMemoryLessons } from './lessons.js';
import { openTestSqlite } from './test-sqlite.js';

const schema = { properties: { count: { type: 'number' }, label: { type: 'string' } }, required: ['count'] };
const day = 86_400_000;

it('learns on a repeat or successful correction and stores placeholders and counters only', () => {
  const db = openTestSqlite(':memory:');
  try {
    const lessons = createMemoryLessons(db);
    const error = new Error('count must be a number, received personal text');
    expect(lessons.lessonForToolFailure('count_items', schema, error)).toBeNull();
    expect(db.prepare('SELECT * FROM mem_tool_lessons').all()).toEqual([]);
    const repeated = lessons.lessonForToolFailure('count_items', schema, error);
    expect(repeated).toMatchObject({
      correctCall: { count: '<number>' }, problem: 'incorrect-input-type', timesSeen: 2, timesShown: 1, timesHelped: 0,
    });
    lessons.recordToolCorrection('count_items', schema, error);
    expect(lessons.lookupToolLessons('count_items', schema)).toEqual([
      { ...repeated, timesSeen: 2, timesShown: 2, timesHelped: 1 },
    ]);
    expect(JSON.stringify(db.prepare('SELECT * FROM mem_tool_lessons').all())).not.toContain('personal text');
    expect(lessons.lessonForToolFailure('count_items', schema, new Error('Rate limit: invalid input'))).toBeNull();

    const secondError = new Error('required count');
    lessons.lessonForToolFailure('count_more', schema, secondError);
    lessons.recordToolCorrection('count_more', schema, secondError);
    expect(lessons.lookupToolLessons('count_more', schema)[0]).toMatchObject({ timesSeen: 1, timesHelped: 1 });
  } finally {
    db.close();
  }
});

it('waits through the missing-tool grace period and drops a changed shape', () => {
  const db = openTestSqlite(':memory:');
  try {
    let now = 0;
    const lessons = createMemoryLessons(db, { now: () => now });
    const error = new Error('required count');
    for (const tool of ['retired', 'changed']) {
      lessons.lessonForToolFailure(tool, schema, error);
      lessons.recordToolCorrection(tool, schema, error);
    }
    expect(lessons.tidy(name => name === 'changed' ? { properties: { count: { type: 'string' } } } : undefined)).toBe(1);
    now += day * 6;
    expect(lessons.tidy(() => undefined)).toBe(0);
    now += day;
    expect(lessons.tidy(() => undefined)).toBe(1);
  } finally {
    db.close();
  }
});
