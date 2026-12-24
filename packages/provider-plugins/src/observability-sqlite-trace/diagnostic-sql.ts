import type { Query } from './timings.js';

/** A run failure's full capture belongs to the trace, outside these observability reads. */
export function errorMessageSql(query: Query, alias: string): string {
  const hasDiagnostics = query("SELECT 1 FROM pragma_table_info('errors') WHERE name = 'diagnostic_message'").length > 0;
  const message = hasDiagnostics ? `${alias}.diagnostic_message` : 'NULL';
  return `CASE WHEN ${alias}.operation = 'run.failure' THEN coalesce(${message}, 'RunFailure') ELSE ${alias}.message END`;
}
