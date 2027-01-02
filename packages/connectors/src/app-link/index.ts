import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveApproval, type ApprovalAnswer } from '@jini-ai/core';
import { z } from 'zod';
import { client, LinkRevoked, endpoint, json, listen, type AppDaemon } from './http.js';
import { registry, type AppRecord, type AppIdentity, type RecordIssue } from './records.js';
import { pairStore, permissions, type Permissions, type AppStorage } from './vault.js';
import { toolServer, toolSession, type SharedTool } from './tools.js';
import { files, type FilePort } from './files.js';
export type { FilePort, FileOffer, FileSource } from './files.js';
export type { SharedTool };
export type { AppIdentity, RecordIssue, AppDaemon, AppStorage };
export type { Permissions };

export interface AppRow extends AppIdentity {
  state: 'found' | 'connected' | 'closed' | 'waiting' | 'off';
  permissions: Permissions | null;
}

export type AppLink = Awaited<ReturnType<typeof setupAppLink>>;

export interface AppLinkOptions {
  app: AppIdentity;
  files?: FilePort;
  tools?: readonly SharedTool[];
  directory: string;
  daemon: AppDaemon;
  storage: AppStorage;
  onRecordIssue(issue: RecordIssue): void;
  askHuman(request: { peer: AppIdentity; choices: readonly ['tools', 'askAI']; signal: AbortSignal }):
    Promise<Extract<ApprovalAnswer, { confirmed: false }> |
      { confirmed: true; choice: 'tools' | 'askAI' | 'both' | 'neither' }>;
}

function proof(key: string, challenge: string) {
  return createHmac('sha256', key).update(challenge).digest('hex');
}

function equal(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Start one app's loopback listener. No discovery or storage runs on import. */
export async function setupAppLink(options: AppLinkOptions) {
  const { app, directory, storage, daemon, onRecordIssue, askHuman } = options;
  const id = app.id;
  const instance = randomUUID();
  const mcp = toolServer(id, options.tools ?? []);
  const records = registry(directory, app, onRecordIssue);
  const store = pairStore(id, storage);
  const wire = client(records, id);
  const { post } = wire;
  const transfers = files(options.files, wire, store);
  const pending = new Map<string, string>();
  const waiting = new Map<string, AbortController>();
  const lifetime = new AbortController();

  async function active(peer: string) {
    const { grant, revision } = await store.load(peer);
    if (!grant) return null;
    try {
      if (await post(peer, '/status', {}, grant.key) !== true) throw new Error('Invalid link status');
      return permissions.parse(grant);
    } catch (error) {
      if (!(error instanceof LinkRevoked)) throw error;
      await store.save(peer, revision, null);
      return null;
    }
  }

  async function connect(peer: string) {
    if (peer === id || waiting.has(peer)) throw new Error('Invalid app connection');
    const controller = new AbortController();
    waiting.set(peer, controller);
    try {
      const existing = await active(peer);
      if (existing) return existing;
      const current = await store.load(peer);
      const key = randomBytes(32).toString('hex');
      pending.set(peer, key);
      const answer = await post(peer, '/pair', {}, key);
      if (answer === null) return null;
      const grant = permissions.parse(answer);
      controller.signal.throwIfAborted();
      await store.save(peer, current.revision, { ...grant, key });
      return grant;
    } finally {
      pending.delete(peer);
      waiting.delete(peer);
    }
  }

  async function approve(peer: string, key: string, res: ServerResponse) {
    if (waiting.has(peer)) throw new Error('Already waiting');
    const controller = new AbortController();
    waiting.set(peer, controller);
    res.once('close', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    try {
      const record = endpoint(records, peer);
      const challenge = randomUUID();
      const response = await post(peer, '/verify', { challenge });
      if (response !== proof(key, challenge)) throw new Error('Unknown request');
      const current = await store.load(peer);
      const answer = await resolveApproval({ signal, askHuman: () => askHuman({ peer: record, choices: ['tools', 'askAI'], signal }) });
      if (!answer.confirmed) return null;
      const grant = { tools: answer.choice === 'both' || answer.choice === 'tools',
        askAI: answer.choice === 'both' || answer.choice === 'askAI' };
      await store.save(peer, current.revision, { ...grant, key });
      return grant;
    } finally { waiting.delete(peer); }
  }

  async function off(peer: string) {
    waiting.get(peer)?.abort();
    const { grant, revision } = await store.load(peer);
    if (!grant) return;
    await store.save(peer, revision, null);
    // Local revocation must succeed even if the peer has already closed.
    await post(peer, '/off', {}, grant.key).catch(() => {});
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const peer = z.string().parse(req.headers['x-app-id']);
    if (peer === id || req.headers['x-app-instance'] !== instance) throw new Error('Unknown app');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/alive') {
      res.end(JSON.stringify(instance));
      return;
    }
    if (req.url === '/verify') {
      const key = pending.get(peer);
      const { challenge } = z.object({ challenge: z.uuid() }).parse(await json(req));
      if (!key) throw new Error('Unknown request');
      res.end(JSON.stringify(proof(key, challenge)));
      return;
    }
    const key = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if (!key) throw new Error('Missing credential');
    if (req.url === '/pair') {
      await json(req);
      res.end(JSON.stringify(await approve(peer, key, res)));
      return;
    }
    return authenticated(peer, key, req, res);
  }

  async function authenticated(peer: string, key: string, req: IncomingMessage, res: ServerResponse) {
    const { grant, revision } = await store.load(peer);
    if (!grant || !equal(grant.key, key)) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === '/mcp' && grant.tools) {
      delete req.headers.authorization;
      return mcp(req, res);
    }
    if (req.url?.startsWith('/files/')) return transfers.serve(peer, revision, req, res);
    if (req.url === '/offer') transfers.notify(peer, await json(req));
    else if (req.url === '/off') await store.save(peer, revision, null);
    else if (req.url !== '/status') throw new Error('Unknown method');
    res.end('true');
  }

  async function row(record: AppRecord): Promise<AppRow> {
    const { id, name, icon, open } = record;
    const app = { id, name, icon, open };
    if (waiting.has(id)) return { ...app, state: 'waiting', permissions: null };
    const { grant, revision } = await store.load(id);
    if (!grant && revision !== null) return { ...app, state: 'off', permissions: null };
    const alive = record.port && await post(id, '/alive', {}).catch(() => null);
    if (alive !== record.instance) {
      return { ...app, state: 'closed', permissions: grant ? permissions.parse(grant) : null };
    }
    if (!grant) return { ...app, state: 'found', permissions: null };
    const current = await active(id);
    return { ...app, state: current ? 'connected' : 'off', permissions: current };
  }

  const server = await listen(daemon, handle);
  try { records.publish(server.port, instance); }
  catch (error) { await server.close(); throw error; }
  return {
    list: () => Promise.all(records.list().map(row)),
    connect, off, offer: transfers.offer, download: transfers.download,
    mcp: (peer: string) => toolSession(id, peer, records, store),
    async connected(peer: string) {
      return (await active(peer)) !== null;
    },
    async close() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      for (const controller of waiting.values()) controller.abort();
      try { records.close(instance); }
      finally { await server.close(); await transfers.close(); }
    },
  };
}
