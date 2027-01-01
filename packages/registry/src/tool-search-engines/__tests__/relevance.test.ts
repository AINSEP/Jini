import { DatabaseSync } from 'node:sqlite';
import { bm25fToolSearchEngine, createToolSearchIndex } from '@jini-ai/core/tool-search-ranker';
import { expect, it, onTestFinished } from 'vitest';
import { createSqliteFts5ToolSearchEngine } from '../sqlite-fts5.js';

it.each(['bm25f', 'sqlite-fts5'])('%s distinguishes a common verb alone from a specific request', name => {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  const engine = name === 'bm25f' ? bm25fToolSearchEngine : createSqliteFts5ToolSearchEngine({ db });
  const rows = [{ id: 'send_mail' }, { id: 'send_invoice' }, { id: 'send_sms' }, { id: 'read_invoice' }];
  const index = createToolSearchIndex({ rows }, { engine });
  const ids = (query: string) => index.search({ query }).map(hit => rows[hit.index]!.id);
  expect.soft(ids('send zebra')).toEqual([]);
  expect.soft(ids('send')).toHaveLength(3);
  expect.soft(ids('sms')).toEqual(['send_sms']);
  expect.soft(ids('send mail')).toEqual(['send_mail']);
  expect.soft(ids('send invoice')[0]).toBe('send_invoice');
});
