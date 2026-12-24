import { describe, expect, it } from 'vitest';
import { requestDatabaseWork } from '../observability.js';

describe('requestDatabaseWork', () => {
  it('reads the two numbers and nothing else', () => {
    expect(requestDatabaseWork({ 'db.query_count': 3, 'db.query_time_ms': 12.5, 'http.route': '/a' }))
      .toEqual({ dbCalls: 3, dbTimeMs: 12.5 });
  });

  it('says nothing when the work was not measured', () => {
    expect(requestDatabaseWork(undefined)).toEqual({});
    expect(requestDatabaseWork({ 'db.query_count': 0, 'db.query_time_ms': 0 })).toEqual({});
    expect(requestDatabaseWork({ 'db.query_count': '3', 'db.query_time_ms': Number.NaN })).toEqual({});
  });
});
