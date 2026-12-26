import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { expect, it, vi } from 'vitest';
import { createBrowserIncidentReporterPorts } from '../index.js';

it('gives the local record and observer the same browser-minted incident reference', () => {
  const time = new Date('2026-01-01T12:00:00Z');
  const now = vi.spyOn(Date, 'now').mockReturnValue(time.getTime());
  const logger = { warn: vi.fn(), error: vi.fn() };
  const reportError = vi.fn();
  const reporter = createErrorReporter(createBrowserIncidentReporterPorts({
    logger,
    observability: { reportError },
    versions: { app: '1.2.3', jini: '4.5.6' },
  }));
  const error = new Error('Render failed');
  try {
    const { errorId } = reporter.record({ error, step: 'render', operation: 'renderer.render' });

    expect(errorId).toMatch(/^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith({ message: `[incident] render failed (error ${errorId})` }, {
      meta: expect.objectContaining({ errorId, time: time.toISOString(), appVersion: '1.2.3', jiniVersion: '4.5.6' }),
    });
    expect(reportError).toHaveBeenCalledExactlyOnceWith({
      error,
      context: expect.objectContaining({ incidentId: errorId, operation: 'renderer.render' }),
    });
  } finally {
    now.mockRestore();
  }
});
