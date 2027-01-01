import { loadOptionalPeer } from '@jini-ai/core/optional-peer';

export function chatSqlPeer<T>(dependency: string, load: () => Promise<T>): Promise<T> {
  return loadOptionalPeer({ feature: 'SQL chat storage', dependency, load }, {
    // Consumers distinguish missing modules from other adapter failures by code.
    createError: ({ message, cause }) => Object.assign(new Error(message, { cause }), {
      code: cause instanceof Error && 'code' in cause ? cause.code : undefined,
    }),
  });
}
