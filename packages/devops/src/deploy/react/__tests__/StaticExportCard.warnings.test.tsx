import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { BuildExportCard } from '../StaticExportCard.js';

it('shows a finished export\'s warnings with their paths', () => {
  const controller = {
    run: { status: 'completed', startedAtIso: null, finishedAtIso: null, outputDir: null, ok: true,
      counts: { routesSucceeded: 1, routesFailed: 0, assetsSucceeded: 0, assetsFailed: 0 },
      warnings: [{ code: 'STATIC_HOST_BROKEN_ROUTES', message: 'These pages need a server.', paths: ['/account'] }] },
  } as unknown as Parameters<typeof BuildExportCard>[0]['controller'];
  const props = {
    deps: { copy: { exportDescription: 'Export', exportCommand: 'export <dir>' } },
    hooks: { useWiredCopyToClipboard: () => ({ copied: false, copy: async () => {} }) },
  } as unknown as Pick<Parameters<typeof BuildExportCard>[0], 'deps' | 'hooks'>;
  const html = renderToStaticMarkup(<BuildExportCard controller={controller} t={text => `Translated ${text}`} {...props} />);
  expect(html).toContain('<p class="save-warning">Translated These pages need a server. <code translate="no">/account</code></p>');
});
