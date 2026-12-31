import { createBrowserObservabilityPort } from '@jini-ai/observability';
import { recordPage } from '@jini-ai/observability/browser';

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
