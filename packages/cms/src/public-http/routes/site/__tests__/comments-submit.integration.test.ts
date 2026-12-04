import { once } from 'node:events';
import express from 'express';
import { expect, it } from 'vitest';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { createCommentSubmitHandler } from '../../../../comments/express/submit-handler.js';
import { registerCommentsSubmitRoute } from '../comments-submit.js';

it('returns the same setup reference for two same-origin comment submissions over HTTP', async () => {
  const id = 'ERR-AAAA-BBBB-CCCC-0001';
  const error = new Error('private comment setup detail');
  const { reporter, reports } = createRecordingReporter({ ids: [id], iso: '2026-01-01T00:00:00Z' });
  const app = express();
  registerCommentsSubmitRoute({ app, deps: {
    createCommentSubmitHandler, reporter, ipHashSalt: Promise.reject(error), workspaceId: 'test',
    ingressPolicy: { submit: async () => ({ ok: false, reason: 'disabled' }) },
    rateLimiter: { check: async () => ({ allowed: true }) }, clientIp: () => '127.0.0.1',
    onAccepted() {}, formParser: express.json(),
    isSameOriginCommentPost: ({ request }) => request.get('origin') === `http://${request.get('host')}`,
  } });
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as { port: number };
    const origin = `http://127.0.0.1:${port}`;
    const submit = (source: string) => fetch(origin + '/api/site/comments', {
      method: 'POST', headers: { origin: source, 'content-type': 'application/json' },
      body: JSON.stringify({ entryId: 'entry-3', authorName: 'Reader', body: 'Thanks for the article' }),
    });
    const crossOrigin = await submit('https://foreign.invalid');
    expect([crossOrigin.status, await crossOrigin.json()]).toEqual([403, { error: 'A same-origin comment submission is required' }]);
    for (const response of [await submit(origin), await submit(origin)]) {
      expect([response.status, await response.json()]).toEqual([500, {
        code: 'INTERNAL_ERROR', error: 'Comments could not be submitted right now. Try again.', requestId: id,
      }]);
    }
    expect(reports.map(report => [report.context.incidentId, report.error])).toEqual([[id, error]]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(failure => failure ? reject(failure) : resolve()));
  }
});
