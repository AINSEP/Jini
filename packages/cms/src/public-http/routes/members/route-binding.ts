/** Framework-independent view of one registration method. The host supplies its registrar;
 * no router implementation or middleware dependency crosses this port. */
export function memberPreflightApp<TApp extends object, TRequest, TResponse, TNext>(required: {
  app: TApp;
  method: 'get' | 'post';
  register: (path: string, handler: (req: TRequest, res: TResponse, next: TNext) => unknown) => unknown;
  preflight: (request: { req: TRequest; res: TResponse }, run: () => unknown) => unknown;
}, _optional: Record<string, never> = {}): TApp {
  // Preserve the app's other methods without copying its mutable state. Exactly one route
  // registration remains observable to the host's route-table pins.
  return Object.assign(Object.create(required.app) as TApp, {
    [required.method]: (path: string, handler: (req: TRequest, res: TResponse, next: TNext) => unknown) =>
      required.register(path, (req, res, next) => required.preflight({ req, res }, () => handler(req, res, next))),
  });
}
