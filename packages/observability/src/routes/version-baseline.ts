import type { ObservabilityBaselineWriter, VersionBaselineRequest } from '@jini-ai/core/contracts/observability-module';
import { fields, finite, InvalidValue, oneOf, optional, plainObject, textUpTo } from './check.js';
import { jsonBody, RouteRefusal, type RouteDefinition } from './respond.js';

const baselineRequest = fields<VersionBaselineRequest>({
  releaseKind: oneOf(['version', 'commit']), baseline: textUpTo(128), since: optional(finite), until: optional(finite),
});

function parseBaseline(body: unknown): VersionBaselineRequest {
  try {
    const input = plainObject(body, 'body');
    const keys = new Set(['releaseKind', 'baseline', 'since', 'until']);
    // A misspelled date should never save a wider time window.
    if (Object.keys(input).some(key => !keys.has(key))) throw new InvalidValue('Unknown baseline request field.');
    return baselineRequest(input, 'body');
  } catch (error) {
    if (!(error instanceof InvalidValue)) throw error;
    throw new RouteRefusal({ status: 400, code: 'observability_invalid_query', message: error.message }, { cause: error });
  }
}

export function baselineRoute(save: ObservabilityBaselineWriter['saveVersionBaseline']): RouteDefinition {
  return { id: 'version_baseline', path: '/versions/baseline', method: 'POST', access: 'write',
    answer: async request => save(parseBaseline(await jsonBody({ request, maxBytes: 1024 }))) };
}
