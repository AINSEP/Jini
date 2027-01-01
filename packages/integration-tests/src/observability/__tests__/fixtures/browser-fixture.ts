import { createBrowserObservabilityPort } from '@jini-ai/observability';
import { recordPage, recordWindowErrors } from '@jini-ai/observability/browser';

const port = createBrowserObservabilityPort({ path: '/observability/browser' });
const page = recordPage({ observability: port, page: '/fixture' }, { signals: port });

document.querySelector('#fail')!.addEventListener('click', () => {
  throw new Error('Fixture browser failure');
});
document.querySelector('#finish')!.addEventListener('click', () => {
  history.pushState(null, '', '/fixture/next');
  page.moved({ page: '/fixture/next' });
  page.dispose();
  void port.flush().then(() => {
    document.body.dataset.dropped = String(port.droppedCount());
  });
});

window.addEventListener('burst', () => {
  const burst = createBrowserObservabilityPort({ path: '/observability/browser' });
  const report = (error: string) => burst.reportError({ error, context: { operation: 'refresh' } });
  for (let index = 0; index < 500; index++) {
    if (index === 200) report('One invoice could not be saved');
    report('Refresh failed');
  }
  void burst.flush().then(() => {
    document.body.dataset.burst = String(burst.droppedCount());
    burst.dispose();
  });
});

window.addEventListener('pressure', () => {
  port.trackRequest({ method: 'GET', path: '/report' }).end({ routePattern: '/report', statusCode: 503 });
  port.trackDbQuery({ system: 'sqlite' }).end({ operation: 'select', error: new Error('busy') });
  port.trackOutboundCall({ method: 'GET', url: location.origin }).end({ statusCode: 502 });
  port.trackAgentRun({ runId: 'summary' }).end({ status: 'interrupted' });
  for (let value = 0; value < 100; value++) port.metric({ name: 'queue.size', value });
  void port.flush().then(() => { document.body.dataset.pressure = String(port.droppedCount()); });
});

// During a frame handoff the page and its host can briefly observe the same window.
window.addEventListener('handoff', () => {
  const detach = recordWindowErrors({ observability: port, environment: window });
  window.setTimeout(function failHandoff() { throw new Error('Frame could not load'); }, 0);
  window.setTimeout(() => {
    detach();
    void port.flush().then(() => { document.body.dataset.handoff = 'done'; });
  }, 0);
});
