/** @file One GET route for each read the reader has. A read it does not have gets no route. */
import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import { queryOf } from './query.js';
import { READS, type ReadDefinition } from './read-table.js';
import type { RouteDefinition } from './respond.js';

function readRoute(reader: ObservabilityReader, definition: ReadDefinition): RouteDefinition {
  const { id, path, method, keys, required, wrap } = definition;
  const read = reader[method] as (this: ObservabilityReader, query: object) => Promise<unknown>;
  return {
    id, path, method: 'GET', access: 'read',
    answer: async request => {
      const result = await read.call(reader, queryOf<object>({ request, keys }, { required }));
      return wrap === undefined ? result : { [wrap]: result };
    },
  };
}

export function readRoutes(reader: ObservabilityReader): RouteDefinition[] {
  return READS.filter(({ method }) => typeof reader[method] === 'function').map(definition => readRoute(reader, definition));
}
