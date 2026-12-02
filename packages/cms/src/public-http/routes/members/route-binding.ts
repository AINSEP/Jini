/** Framework-independent wrapper for one registration port. The host supplies its registrar;
 * no router implementation or middleware dependency crosses this port. */
export function memberPreflightApp<TRequest, TResponse, TNext>(required: {
  register: (required: { path: string; handler: (req: TRequest, res: TResponse, next: TNext) => unknown }) => unknown;
  preflight: (request: { req: TRequest; res: TResponse }, run: () => unknown) => unknown;
}, _optional: Record<string, never> = {}) {
  // Exactly one route registration remains observable to the host's route-table pins.
  // Return a registrar, never a view that pretends to preserve an arbitrary app's callability.
  return ({ path, handler }: { path: string; handler: (req: TRequest, res: TResponse, next: TNext) => unknown }, _optional: Record<string, never> = {}) =>
    required.register({ path, handler: (req, res, next) => required.preflight({ req, res }, () => handler(req, res, next)) });
}
