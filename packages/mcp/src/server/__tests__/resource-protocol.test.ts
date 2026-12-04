import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { describe, expect, it } from 'vitest';
import {
  buildResourceIndex,
  handleResourceRead,
  resourcesToList,
  type McpResourceDef,
} from '../resource-protocol.js';
import type { McpToolContext } from '../tool-protocol.js';

const ctx: McpToolContext = { baseUrl: 'http://d.example', fetchImpl: fetch };

function makeResource(overrides: Partial<McpResourceDef> = {}): McpResourceDef {
  return {
    uri: 'jini://noop',
    name: 'Noop',
    read: () => ({ text: 'hello' }),
    ...overrides,
  };
}

describe('resourcesToList', () => {
  it('projects uri/name and omits description/mimeType when unset', () => {
    const resource = makeResource();
    expect(resourcesToList({ resources: [resource] })).toEqual([{ uri: 'jini://noop', name: 'Noop' }]);
  });

  it('includes description and mimeType when set', () => {
    const resource = makeResource({ description: 'a resource', mimeType: 'application/json' });
    expect(resourcesToList({ resources: [resource] })[0]).toEqual({
      uri: 'jini://noop',
      name: 'Noop',
      description: 'a resource',
      mimeType: 'application/json',
    });
  });
});

describe('buildResourceIndex', () => {
  it('indexes resources by uri', () => {
    const a = makeResource({ uri: 'jini://a' });
    const b = makeResource({ uri: 'jini://b' });
    const index = buildResourceIndex({ resources: [a, b] });
    expect(index.get('jini://a')).toBe(a);
    expect(index.get('jini://b')).toBe(b);
    expect(index.size).toBe(2);
  });

  it('builds an empty index for an empty list', () => {
    expect(buildResourceIndex({ resources: [] }).size).toBe(0);
  });

  it('throws on a duplicate resource uri', () => {
    expect(() =>
      buildResourceIndex({ resources: [makeResource({ uri: 'jini://dup' }), makeResource({ uri: 'jini://dup' })] }),
    ).toThrow('createMcpToolServer: duplicate resource uri "jini://dup"');
  });
});

describe('handleResourceRead', () => {
  it('throws for an unknown/adversarial uri instead of silently returning empty content', async () => {
    // Includes uris an attacker-controlled MCP client might probe with: a scheme this package
    // never registers (including a legacy product-scheme shape from an unrelated origin server)
    // and an empty string — all must fail closed, not resolve to something unintended.
    await expect(handleResourceRead({ uri: 'jini://missing', resources: buildResourceIndex({ resources: [] }), ctx })).rejects.toThrow(
      'unsupported resource URI: jini://missing',
    );
    await expect(handleResourceRead({ uri: 'legacy-scheme://focus/active', resources: buildResourceIndex({ resources: [] }), ctx })).rejects.toThrow(
      'unsupported resource URI: legacy-scheme://focus/active',
    );
    await expect(handleResourceRead({ uri: '', resources: buildResourceIndex({ resources: [] }), ctx })).rejects.toThrow(
      'unsupported resource URI: ',
    );
  });

  it('reads the matched resource and wraps the result as MCP contents, with no mimeType key when none is set', async () => {
    const resources = buildResourceIndex({ resources: [makeResource({ uri: 'jini://a', read: () => ({ text: 'body' }) })] });
    const result = await handleResourceRead({ uri: 'jini://a', resources, ctx });
    expect(result).toEqual({ contents: [{ uri: 'jini://a', text: 'body' }] });
  });

  it('falls back to the resource def\'s own mimeType when the read result omits one', async () => {
    const resources = buildResourceIndex({ resources: [
      makeResource({ uri: 'jini://a', mimeType: 'application/json', read: () => ({ text: '{}' }) }),
    ] });
    const result = await handleResourceRead({ uri: 'jini://a', resources, ctx });
    expect(result).toEqual({ contents: [{ uri: 'jini://a', text: '{}', mimeType: 'application/json' }] });
  });

  it('lets a per-read mimeType override the resource def\'s own default', async () => {
    const resources = buildResourceIndex({ resources: [
      makeResource({
        uri: 'jini://a',
        mimeType: 'application/json',
        read: () => ({ text: 'plain', mimeType: 'text/plain' }),
      }),
    ] });
    const result = await handleResourceRead({ uri: 'jini://a', resources, ctx });
    expect(result).toEqual({ contents: [{ uri: 'jini://a', text: 'plain', mimeType: 'text/plain' }] });
  });

  it('passes the context through to read', async () => {
    let seenCtx: unknown;
    const resources = buildResourceIndex({ resources: [
      makeResource({ uri: 'jini://a', read: ({ ctx: readCtx }) => { seenCtx = readCtx; return { text: 'ok' }; } }),
    ] });
    await handleResourceRead({ uri: 'jini://a', resources, ctx });
    expect(seenCtx).toBe(ctx);
  });

  it('awaits an async read', async () => {
    const resources = buildResourceIndex({ resources: [
      makeResource({ uri: 'jini://a', read: async () => Promise.resolve({ text: 'async-ok' }) }),
    ] });
    const result = await handleResourceRead({ uri: 'jini://a', resources, ctx });
    expect(result).toEqual({ contents: [{ uri: 'jini://a', text: 'async-ok' }] });
  });

  it('returns fixed copy when read throws an Error', async () => {
    const resources = buildResourceIndex({ resources: [
      makeResource({ uri: 'jini://a', read: () => { throw new Error('boom'); } }),
    ] });
    await expect(handleResourceRead({ uri: 'jini://a', resources, ctx })).rejects.toThrow('The resource could not be read. Share the error reference with support. (error ERR-0000-0000-0000-0000)');
  });

  it('returns fixed copy when read throws a non-Error value', async () => {
    const resources = buildResourceIndex({ resources: [
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      makeResource({ uri: 'jini://a', read: () => { throw 'oops'; } }),
    ] });
    await expect(handleResourceRead({ uri: 'jini://a', resources, ctx })).rejects.toThrow('The resource could not be read. Share the error reference with support. (error ERR-0000-0000-0000-0000)');
  });

  it('keeps a secret-bearing reader error out of the MCP response', async () => {
    const resources = buildResourceIndex({ resources: [
      makeResource({
        uri: 'jini://a',
        read: () => { throw new Error('daemon 400: apikey=abcdefghijklmnopqrstuvwxyz123456'); },
      }),
    ] });
    await expect(handleResourceRead({ uri: 'jini://a', resources, ctx })).rejects.toThrow('The resource could not be read. Share the error reference with support. (error ERR-0000-0000-0000-0000)');
  });
});

it('records a resource outage once and returns an MCP internal error with the same reference', async () => {
  const errorId = 'ERR-0300-0000-0000-0000';
  const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: '2026-12-01T00:00:00Z' });
  const resources = buildResourceIndex({ resources: [
    makeResource({ uri: 'jini://outage', read: () => { throw new Error('private path /srv/customers'); } }),
  ] });
  const context = { ...ctx, reporter };
  await expect(handleResourceRead({ uri: 'jini://missing', resources, ctx: context })).rejects.toThrow('unsupported resource URI: jini://missing');
  expect(reports).toHaveLength(0);
  await expect(handleResourceRead({ uri: 'jini://outage', resources, ctx: context })).rejects.toMatchObject({
    code: -32603,
    message: `The resource could not be read. Share the error reference with support. (error ${errorId})`,
    data: { errorId },
  });
  expect(reports.map(report => report.context.incidentId)).toEqual([errorId]);
});

it('records a reader failure while accessing the resource content', async () => {
  const errorId = 'ERR-0300-0000-0000-0000';
  const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: '2026-12-01T00:00:00Z' });
  const resource = makeResource({ read: () => ({
    get text(): string { throw new Error('private resource path /srv/customers'); },
  }) });
  const resources = buildResourceIndex({ resources: [resource] });
  await expect(handleResourceRead({ uri: resource.uri, resources, ctx: { ...ctx, reporter } })).rejects.toMatchObject({
    code: -32603,
    message: `The resource could not be read. Share the error reference with support. (error ${errorId})`,
    data: { errorId },
  });
  expect(reports.map(report => report.context.incidentId)).toEqual([errorId]);
});
