import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const path = process.argv[2]!;
const { sqlite, db } = openTestTraceDatabase(path);
const store = createSqliteTraceStore({ path, tags: { app: 'test', scenario: 'disk', commit: 'one' }, open: () => db });
await store.open();
sqlite.function('stop_writer', () => { process.kill(process.pid, 'SIGKILL'); return null; });
sqlite.exec('CREATE TEMP TRIGGER stop AFTER INSERT ON errors BEGIN SELECT stop_writer(); END');
store.recordError({ errorId: 'interrupted', operation: 'save', message: 'Interrupted', occurredAt: 200 });
await store.flush({});
