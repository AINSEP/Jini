import { AsyncLocalStorage } from 'node:async_hooks';

// One exception can be reused across requests. Only share receipts inside the current request.
const receipts = new AsyncLocalStorage<WeakMap<object, string>>();

export function runWithRequestIncidents<T>({ work }: { work: () => T }): T {
  return receipts.run(new WeakMap(), work);
}

export function requestIncidents() {
  return receipts.getStore();
}
