import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';
import { requestIncidentChannel, requestIncidents, runWithRequestIncidents } from '@jini-ai/core/errors/request-incidents';

const scope = new AsyncLocalStorage<WeakMap<object, string>>();
const requests = channel(requestIncidentChannel);
requests.bindStore(scope);

export function withIncidentScope<T>(work: () => T): T {
  return runWithRequestIncidents({ work, run: (receipts, next) => requests.runStores(receipts, next) });
}

export function currentIncidents() {
  return requestIncidents(scope);
}
