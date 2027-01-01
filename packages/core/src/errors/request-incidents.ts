type Receipts = WeakMap<object, string>;

/** Node hosts bind their async storage to this channel before serving requests. */
export const requestIncidentChannel = Symbol('@jini-ai/request-incidents');

// One exception can be reused across requests. Only share receipts inside the current request.
export function runWithRequestIncidents<T>({ work, run }: {
  work: () => T;
  run: (receipts: Receipts, work: () => T) => T;
}): T {
  return run(new WeakMap(), work);
}

export function requestIncidents(scope: { getStore(): Receipts | undefined }) {
  return scope.getStore();
}
