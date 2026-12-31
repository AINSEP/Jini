import { request as httpRequest } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import Fastify from 'fastify';
import { describe, expect, it, onTestFinished } from 'vitest';
import { serverConformance, type ConformanceTarget } from '@jini-ai/core/contracts/server/conformance';
import { createNodeDispatcher } from '../node-bridge.js';

function expressTarget(): ConformanceTarget {
  const dispatcher = createNodeDispatcher();
  const app = express();
  app.use((incoming, out) => { void dispatcher.handle({ incoming, out }); });
  const listener = app.listen(0, '127.0.0.1');
  const ready = once(listener, 'listening');
  onTestFinished(async () => {
    await ready;
    await new Promise<void>(resolve => listener.close(() => resolve()));
  });
  return {
    server: dispatcher.server,
    async fetch(request) {
      await ready;
      const address = listener.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
      return new Promise<Response>((resolve, reject) => {
        const url = new URL(request.url);
        const client = httpRequest({ host: '127.0.0.1', port: address.port, path: url.pathname + url.search, method: request.method }, response => {
          const chunks: Buffer[] = [];
          response.on('data', chunk => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode ?? 500 })));
        });
        client.on('error', reject);
        client.end();
      });
    },
  };
}

function fastifyTarget(): ConformanceTarget {
  const dispatcher = createNodeDispatcher();
  // Fastify detects malformed escapes before onRequest. Let the route table decide those too.
  const app = Fastify({ routerOptions: {
    onBadUrl: (_path, incoming, out) => { void dispatcher.handle({ incoming, out }); },
  } });
  app.addHook('onRequest', async (request, reply) => {
    reply.hijack();
    await dispatcher.handle({ incoming: request.raw, out: reply.raw });
  });
  onTestFinished(async () => { await app.close(); });
  return {
    server: dispatcher.server,
    async fetch(request) {
      const url = new URL(request.url);
      const response = await app.inject({ method: request.method as 'GET' | 'HEAD', url: url.pathname + url.search });
      return new Response(response.body, { status: response.statusCode });
    },
  };
}

for (const [name, makeServer] of Object.entries({ Express: expressTarget, Fastify: fastifyTarget })) {
  describe(name, () => serverConformance({ describe, it, expect }, { makeServer }));
}
