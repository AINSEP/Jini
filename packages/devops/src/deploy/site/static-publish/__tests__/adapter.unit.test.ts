import { join } from "node:path";
import type { StaticPublishFormDestinationPort } from "../adapter.js";
import { publishFixture } from "./publish.fixture.js";
import assert from 'node:assert/strict';
import { expect, test, vi } from 'vitest';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { adaptInstalledTarget, publishStaticSite, type StaticPublishDeps, type StaticPublishInput } from '../adapter.js';

/** A recording reporter handing out `count` real incident ids, ERR-1111-1111-1111-0001 upward. */
function recording(count = 1) {
  return createRecordingReporter({ ids: Array.from({ length: count }, (_, index) => `ERR-1111-1111-1111-${String(index + 1).padStart(4, '0')}`), iso: '2026-01-01T00:00:00.000Z' });
}

test('a credential changed since domain review cannot reach export or publication', async () => {
  let writes = 0;
  const target = { descriptor: { id: 'host', configFields: [] }, module: { validateConfig: () => null, basePath: () => undefined } };
  const deps = { credentialSource: { resolve: async () => ({ ok: true, token: 'new-token', basis: { kind: 'env' } }) },
    loadDeployTargets: async () => ({ get: () => target, refusals: [] }),
    tracker: { trace: async ({ run }: { run(span: { setOutcome(): void }): Promise<unknown> }) => run({ setOutcome() {} }) },
    buildTarget: () => { writes++; throw new Error('unreviewed publication'); },
  } as unknown as StaticPublishDeps;
  const input = { workspaceId: 'ws', projectName: 'Site', config: { target: 'host' },
    domainApproval: { credentialBinding: 'old-binding' }, exportSiteBound: async () => { writes++; },
  } as unknown as StaticPublishInput;
  assert.deepEqual(await publishStaticSite(deps, input), { ok: false, code: 'INVALID_CONFIG', message: 'CREDENTIAL_CHANGED: The connection changed after domain review. Preview and confirm again before publishing.' });
  assert.equal(writes, 0);
});

test('rejects invalid project and provider configuration before touching credentials', async () => {
  const f = publishFixture();
  for (const projectName of ['  ', 'x'.repeat(201)]) {
    expect(await publishStaticSite(f.deps, { ...f.input, projectName })).toEqual({
      ok: false, code: 'INVALID_CONFIG', message: 'projectName must be 1-200 characters',
    });
  }
  expect(await publishStaticSite(f.deps, { ...f.input, config: { target: 'host', bucket: 'bad' } })).toEqual({
    ok: false, code: 'INVALID_CONFIG', message: 'Bucket is invalid',
  });
  expect(f.resolve).not.toHaveBeenCalled();
  expect(f.publish).not.toHaveBeenCalled();
});

test('returns credential setup for a refusal, an unreadable connection, or an unusable target', async () => {
  const f = publishFixture();
  const input = { ...f.input, credentialId: 'selection' };
  f.resolve.mockResolvedValueOnce({ ok: false, reason: 'Connection is disabled.' })
    .mockRejectedValueOnce(new Error('vault is locked'));
  f.create.mockImplementationOnce(() => { throw new Error('private configuration'); });
  const setup = { setupToolId: 'credential_save', prefill: { kind: 'publish-host', target: 'host' } };
  const { reporter, reports } = recording();
  for (const message of ['Connection is disabled.', 'The saved publishing credential could not be read. (error ERR-1111-1111-1111-0001)', 'credential is not usable for host']) {
    expect(await publishStaticSite({ ...f.deps, reporter }, input)).toEqual({
      ok: false, code: 'NO_CREDENTIALS_CONFIGURED', credentialSetup: setup, message: message === 'credential is not usable for host' ? message : `${message} If this site has no saved publishing key, choose one you have already saved or add a new one, then publish again.`,
    });
  }
  expect(f.resolve.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ workspaceId: 'workspace-7', target: 'host', credentialId: 'selection' }]));
  expect(reports).toHaveLength(1);
  expect(f.exportSiteBound).not.toHaveBeenCalled();
  expect(f.publish).not.toHaveBeenCalled();
});

test('passes clean export bytes, headers and job progress through the installed host ABI', async () => {
  const f = publishFixture();
  const onProgress = vi.fn();
  const providerProgress = { phase: 'uploading', deploymentCreated: true, deploymentId: 'remote-41' } as const;
  f.publish.mockImplementationOnce(async received => {
    received.onProgress?.(providerProgress);
    return { targetId: 'host', url: f.url, status: 'ready', deploymentId: 'remote-41', providerMetadata: { branch: 'release' } };
  });
  f.resolve.mockResolvedValueOnce({ ok: true, token: 'saved-token', credentialId: 'saved-12', basis: { id: 'saved-12', revision: 8 } });
  const result = await publishStaticSite(f.deps, { ...f.input, onProgress });
  expect(result).toEqual({ ok: true, targetId: 'host', url: f.url, status: 'ready', deploymentId: 'remote-41', basePath: '/docs', providerMetadata: { branch: 'release' }, credentialId: 'saved-12' });
  expect(f.create).toHaveBeenCalledExactlyOnceWith({ credential: { token: 'saved-token' }, config: { target: 'host', bucket: 'studio' }, kit: f.kit });
  expect(f.exportSiteBound).toHaveBeenCalledExactlyOnceWith({ outputDir: join('/publish', 'host', 'run-8'), clean: true, basePath: '/docs', publicUrl: f.url });
  expect(f.publish).toHaveBeenCalledExactlyOnceWith({
    projectName: 'Studio', files: [{ file: 'index.html', data: '<h1>Studio</h1>', contentType: 'text/html' }],
    responseHeaders: { 'X-Content-Type-Options': 'nosniff' }, metadata: { target: 'host', bucket: 'studio' }, onProgress: expect.any(Function),
  });
  expect(onProgress.mock.calls).toEqual([[{ progress: { phase: 'uploading', deploymentCreated: 'unknown' } }], [{ progress: providerProgress }]]);
});

test('distinguishes failed provider jobs from uploads still awaiting reachability', async () => {
  const f = publishFixture();
  f.publish
    .mockResolvedValueOnce({ targetId: 'host', url: f.url, status: 'failed', deploymentId: 'dead-3' })
    .mockResolvedValueOnce({ targetId: 'host', url: f.url, status: 'link-delayed', deploymentId: 'new-6', providerMetadata: { branch: 'docs' } })
    .mockRejectedValueOnce('remote disconnected');
  const { reporter, reports } = recording(2);
  const run = () => publishStaticSite({ ...f.deps, reporter }, f.input);
  expect(await run()).toEqual({ ok: false, code: 'PROVIDER_ERROR', message: 'Publishing to host failed. Check the provider dashboard before publishing again. Deployment ID: dead-3. (error ERR-1111-1111-1111-0001)' });
  expect(await run()).toEqual({
    ok: 'partial', targetId: 'host', url: f.url, status: 'link-delayed', deploymentId: 'new-6', basePath: '/docs', providerMetadata: { branch: 'docs' },
    message: 'Published to host, but the public URL is not confirmed reachable yet (status: link-delayed).',
  });
  expect(await run()).toEqual({ ok: false, code: 'PROVIDER_ERROR', message: 'The hosting provider could not publish the site. Check its dashboard before publishing again. (error ERR-1111-1111-1111-0002)' });
  expect(reports).toHaveLength(2);
});

test('passes publish notes through the credential redactor', async () => {
  const f = publishFixture();
  f.publish.mockResolvedValueOnce({
    targetId: 'host', url: f.url, status: 'ready',
    notes: ['Using the fallback address.', 'Reference fixture-token-93481.'],
  });
  const outcome = await publishStaticSite(f.deps, f.input);
  expect(outcome).toMatchObject({
    ok: true,
    notes: ['Using the fallback address.', expect.stringMatching(/^Reference (?!.*fixture-token-93481).+\.$/)],
  });
});

test('a refused export never publishes and its explanation cannot disclose a credential', async () => {
  const f = publishFixture();
  f.exportSiteBound.mockRejectedValueOnce(new Error('could not read fixture-token-93481'));
  const result = await publishStaticSite(f.deps, f.input);
  expect(result).toEqual({
    ok: false, code: 'EXPORT_FAILED', message: expect.stringMatching(/^export failed before publishing could start: could not read (?!.*fixture-token-93481).+$/),
  });
  expect(f.publish).not.toHaveBeenCalled();
});

const brokenRoutes = { code: 'STATIC_HOST_BROKEN_ROUTES', message: 'These pages need a server.', paths: ['/account'] };

test.each([['ready', true], ['protected', 'partial']] as const)('keeps export warnings on a %s publish without blocking it', async (status, ok) => {
  const f = publishFixture();
  f.publish.mockResolvedValue({ targetId: 'host', url: f.url, status });
  const exportSiteBound: StaticPublishInput['exportSiteBound'] = async options => ({ ...await f.exportSiteBound(options), warnings: [brokenRoutes] });
  const result = await publishStaticSite(f.deps, { ...f.input, exportSiteBound });
  expect(result).toMatchObject({ ok, warnings: [brokenRoutes] });
  expect(result).not.toHaveProperty('consentWarning');
  expect(f.publish).toHaveBeenCalledOnce();
});

test('prepares the external forms destination, publishes rewritten pages, and saves its key only after delivery', async () => {
  const f = publishFixture();
  const submitUrl = 'https://forms.example.test/receive';
  const save = vi.fn(async () => { throw new Error('key store is read-only'); });
  const prepare = vi.fn<StaticPublishFormDestinationPort['prepare']>().mockResolvedValue({ submitUrl, save });
  const previewInput = vi.fn<StaticPublishFormDestinationPort['previewInput']>();
  const rewritten = [{ file: 'index.html', data: '<form action="https://forms.example.test/receive"></form>', contentType: 'text/html' }];
  const rewriteFormActions = vi.fn(() => rewritten);
  const exportSiteBound: StaticPublishInput['exportSiteBound'] = async options => ({ ...await f.exportSiteBound(options), consentWarning: 'Tag consent is not enabled.' });
  const pluginExportHosts = vi.fn<NonNullable<StaticPublishDeps['pluginExportHosts']>>().mockRejectedValue(new Error('catalog unavailable'));
  const { reporter, reports } = recording(2);
  const deps = { ...f.deps, reporter, formDestination: { prepare, previewInput }, rewriteFormActions, pluginExportHosts };
  const result = await publishStaticSite(deps, { ...f.input, exportSiteBound });
  expect(result).toEqual({ ok: true, targetId: 'host', url: f.url, status: 'ready', basePath: '/docs', consentWarning: 'Tag consent is not enabled.' });
  expect(prepare).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace-7', hostingTargetId: 'host', projectName: 'Studio', kit: f.kit });
  expect(rewriteFormActions).toHaveBeenCalledExactlyOnceWith({ files: [{ file: 'index.html', data: '<h1>Studio</h1>', contentType: 'text/html' }], submitUrl });
  expect(f.publish).toHaveBeenCalledExactlyOnceWith({ projectName: 'Studio', files: rewritten, metadata: { target: 'host', bucket: 'studio' }, responseHeaders: { 'X-Content-Type-Options': 'nosniff' } });
  expect(save).toHaveBeenCalledExactlyOnceWith({ url: f.url });
  expect(save.mock.invocationCallOrder[0]!).toBeGreaterThan(f.publish.mock.invocationCallOrder[0]!);
  expect(f.warn.mock.calls.map(([message]) => message)).toEqual([
    '[static-publish] Could not read plugin export hosts. (error ERR-1111-1111-1111-0001)',
    '[static-publish] The form receiver key could not be saved. The next publish will replace it. (error ERR-1111-1111-1111-0002)',
  ]);
  expect(reports).toHaveLength(2);
});

test('warns, and still publishes, when exported forms have nothing to receive them', async () => {
  const f = publishFixture();
  const data = '<form action="/docs/forms/contact/submit"></form><form action="https://other.example.test/forms/x/submit"></form>';
  const exportSiteBound: StaticPublishInput['exportSiteBound'] = async options => {
    const report = await f.exportSiteBound(options);
    return { ...report, routes: { ...report.routes, succeeded: [{ ...report.routes.succeeded[0]!, data }] } };
  };
  const result = await publishStaticSite(f.deps, { ...f.input, exportSiteBound });
  expect(result).toMatchObject({ ok: true, formsWarning: { code: 'FORMS_WITHOUT_RECEIVER', pages: ['index.html'], forms: ['contact'] } });
  expect(f.publish).toHaveBeenCalledTimes(1);
});

test('turns off forms that nothing can receive when the host supplies its HTML editor', async () => {
  const f = publishFixture();
  const data = '<form action="/docs/forms/contact/submit"></form>';
  const exportSiteBound: StaticPublishInput['exportSiteBound'] = async options => {
    const report = await f.exportSiteBound(options);
    return { ...report, routes: { ...report.routes, succeeded: [{ ...report.routes.succeeded[0]!, data }] } };
  };
  const form = { tagName: 'form', sourceCodeLocation: { startOffset: 0, endOffset: data.length, startTag: { startOffset: 0, endOffset: data.length - 7 } } };
  const formSourceEdits: NonNullable<StaticPublishDeps['formSourceEdits']> = {
    elements: () => [form],
    attribute: ({ name }) => name === 'action' ? '/docs/forms/contact/submit' : undefined,
    editedHtml: () => '<form method="dialog"></form>',
    escapeHtml: ({ text }) => text,
  };
  const result = await publishStaticSite({ ...f.deps, formSourceEdits }, { ...f.input, exportSiteBound });
  expect(result).toMatchObject({ ok: true, formsWarning: { code: 'FORMS_WITHOUT_RECEIVER' } });
  expect(f.publish).toHaveBeenCalledWith(expect.objectContaining({ files: [expect.objectContaining({ data: '<form method="dialog"></form>' })] }));
});

test('does not publish when the forms destination cannot be prepared', async () => {
  const f = publishFixture();
  const prepare = vi.fn<StaticPublishFormDestinationPort['prepare']>().mockRejectedValue('receiver is not configured');
  const previewInput = vi.fn<StaticPublishFormDestinationPort['previewInput']>();
  const { reporter, reports } = recording();
  expect(await publishStaticSite({ ...f.deps, reporter, formDestination: { prepare, previewInput } }, f.input)).toEqual({
    ok: false, code: 'EXPORT_FAILED', message: "Could not prepare form submissions. Check the site's forms, then publish again. (error ERR-1111-1111-1111-0001)",
  });
  expect(reports).toHaveLength(1);
  expect(f.publish).not.toHaveBeenCalled();
});

test('adds plugin-declared hosts to report-only CSP and forwards the co-hosted receiver configuration', async () => {
  const f = publishFixture();
  const reportOnlyHeader = 'Content-Security-Policy-Report-Only';
  const initialPolicy = "default-src 'none'; script-src 'self'; connect-src 'self'";
  const hosting = { secret: 'receiver-key', forms: [{ slug: 'contact', fields: [{ name: 'email', required: true }] }] };
  const save = vi.fn<NonNullable<Awaited<ReturnType<StaticPublishFormDestinationPort['prepare']>>['save']>>();
  const prepare = vi.fn<StaticPublishFormDestinationPort['prepare']>().mockResolvedValue({ hosting, save });
  const previewInput = vi.fn<StaticPublishFormDestinationPort['previewInput']>();
  const { reporter, reports } = recording();
  const deps: StaticPublishDeps = {
    ...f.deps, hostKit: f.kit, reporter,
    formDestination: { prepare, previewInput },
    publicPageSecurityHeaders: () => ({
      [reportOnlyHeader]: initialPolicy,
      'Content-Security-Policy': initialPolicy,
      'X-Frame-Options': 'DENY',
    }),
    pluginExportHosts: async () => ({ script: ['https://js.example.test'], connect: ['https://api.example.test', 'https://invalid.example.test/path'], frame: [] }),
  };
  f.publish.mockResolvedValueOnce({ targetId: 'host', status: 'failed', url: f.url,
    statusMessage: 'Provider denied this deployment for fixture-token-93481.' });
  const result = await publishStaticSite(deps, f.input);
  expect(f.publish).toHaveBeenCalledExactlyOnceWith({
    projectName: 'Studio', files: [{ file: 'index.html', data: '<h1>Studio</h1>', contentType: 'text/html' }],
    metadata: { target: 'host', bucket: 'studio', formDestination: hosting },
    responseHeaders: {
      [reportOnlyHeader]: "default-src 'none'; script-src 'self' https://js.example.test; connect-src 'self' https://api.example.test",
      'Content-Security-Policy': initialPolicy, 'X-Frame-Options': 'DENY',
    },
  });
  expect(result).toEqual({ ok: false, code: 'PROVIDER_ERROR', message: 'Publishing to host failed. Check the provider dashboard before publishing again. Deployment ID: unknown. (error ERR-1111-1111-1111-0001)' });
  expect(reports).toHaveLength(1);
  expect(save).not.toHaveBeenCalled();
});

test('adapts a legacy installed target using a positional reachability URL and the original provider receiver', async () => {
  const f = publishFixture();
  const checkReachability = vi.fn(async (_url: string) => ({ reachable: true, statusCode: 204 }));
  const legacy = { ...f.installed, checkReachability,
    async resolvePublicUrl({ projectName }: { projectName: string }) {
      return `https://${this.id}.example.test/${projectName.toLowerCase()}/`;
    },
  };
  const target = adaptInstalledTarget(legacy);
  expect(await target.resolvePublicUrl?.({ projectName: 'Studio' })).toBe('https://host.example.test/studio/');
  expect(await target.checkReachability({ url: 'https://host.example.test/studio/' })).toEqual({ reachable: true, statusCode: 204 });
  expect(checkReachability).toHaveBeenCalledExactlyOnceWith('https://host.example.test/studio/');
});

test('an injected target can publish at the root without creating an installed provider target', async () => {
  const f = publishFixture();
  const { basePath: _basePath, ...rootModule } = f.target.module;
  f.loadDeployTargets.mockResolvedValue({ ...f.registry, get: id => id === 'host' ? { ...f.target, module: rootModule } : undefined });
  const buildTarget = vi.fn<NonNullable<StaticPublishDeps['buildTarget']>>().mockReturnValue({
    id: 'injected-host', publish: async ({ projectName, files }) => ({
      targetId: 'host', status: projectName === 'Studio' && files[0]?.file === 'index.html' ? 'ready' : 'failed', url: f.url,
    }),
    checkReachability: async () => ({ reachable: true }),
  });
  expect(await publishStaticSite({ ...f.deps, buildTarget }, f.input)).toEqual({ ok: true, targetId: 'host', status: 'ready', url: f.url });
  expect(buildTarget).toHaveBeenCalledExactlyOnceWith({ target: 'host', bucket: 'studio' }, { token: 'fixture-token-93481' });
  expect(f.create).not.toHaveBeenCalled();
  expect(f.exportSiteBound).toHaveBeenCalledExactlyOnceWith({ outputDir: join('/publish', 'host', 'run-8'), clean: true });
});

test.each([
  { label: 'ordinary error', error: new Error('provider unavailable') },
  { label: 'non-Error value', error: 503 },
])('a $label from credential resolution yields setup guidance without exporting', async ({ error }) => {
  const f = publishFixture();
  f.resolve.mockRejectedValueOnce(error);
  const { reporter, reports } = recording();
  expect(await publishStaticSite({ ...f.deps, reporter }, f.input)).toEqual({
    ok: false, code: 'NO_CREDENTIALS_CONFIGURED', credentialSetup: { setupToolId: 'credential_save', prefill: { kind: 'publish-host', target: 'host' } },
    message: `The saved publishing credential could not be read. (error ERR-1111-1111-1111-0001) If this site has no saved publishing key, choose one you have already saved or add a new one, then publish again.`,
  });
  expect(reports).toHaveLength(1);
  expect(f.exportSiteBound).not.toHaveBeenCalled();
});

test('a provider error uses fixed recovery copy and a failed job without identity says unknown', async () => {
  const f = publishFixture();
  f.publish.mockRejectedValueOnce(new Error('provider rejected deployment'))
    .mockResolvedValueOnce({ targetId: 'host', url: f.url, status: 'failed' });
  const { reporter, reports } = recording(2);
  expect(await publishStaticSite({ ...f.deps, reporter }, f.input)).toEqual({ ok: false, code: 'PROVIDER_ERROR', message: 'The hosting provider could not publish the site. Check its dashboard before publishing again. (error ERR-1111-1111-1111-0001)' });
  expect(await publishStaticSite({ ...f.deps, reporter }, f.input)).toEqual({ ok: false, code: 'PROVIDER_ERROR', message: 'Publishing to host failed. Check the provider dashboard before publishing again. Deployment ID: unknown. (error ERR-1111-1111-1111-0002)' });
  expect(reports).toHaveLength(2);
});

test('default kit construction forwards observability to both the host and forms receiver', async () => {
  const f = publishFixture();
  const observability: NonNullable<StaticPublishDeps['observability']> = {
    trackRequest: () => { throw new Error('unexpected request'); }, trackDbQuery: () => { throw new Error('unexpected query'); },
    trackOutboundCall: () => { throw new Error('unexpected outbound call'); }, trackAgentRun: () => { throw new Error('unexpected agent run'); },
    trackOperation: () => { throw new Error('unexpected operation'); }, reportError: () => {}, metric: () => {},
  };
  const createDeployHostKit = vi.fn<StaticPublishDeps['createDeployHostKit']>(() => f.kit);
  const save = vi.fn(async () => {});
  const prepare = vi.fn<StaticPublishFormDestinationPort['prepare']>(async () => ({ save }));
  expect(await publishStaticSite({ ...f.deps, observability, createDeployHostKit,
    formDestination: { prepare, previewInput: async () => ({}) },
  }, f.input)).toEqual({ ok: true, targetId: 'host', url: f.url, status: 'ready', basePath: '/docs' });
  expect(createDeployHostKit.mock.calls).toEqual([[{ observability }], [{ observability }]]);
  expect(prepare).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace-7', hostingTargetId: 'host', projectName: 'Studio', kit: f.kit });
  expect(save).toHaveBeenCalledExactlyOnceWith({ url: f.url });
});

test('an Error preparing forms gives an actionable export failure and does not publish', async () => {
  const f = publishFixture();
  const prepare: StaticPublishFormDestinationPort['prepare'] = async () => { throw new Error('receiver missing'); };
  const { reporter, reports } = recording();
  expect(await publishStaticSite({ ...f.deps, hostKit: f.kit, reporter, formDestination: { prepare, previewInput: async () => ({}) } }, f.input)).toEqual({
    ok: false, code: 'EXPORT_FAILED', message: "Could not prepare form submissions. Check the site's forms, then publish again. (error ERR-1111-1111-1111-0001)",
  });
  expect(reports).toHaveLength(1);
  expect(f.publish).not.toHaveBeenCalled();
});

test('publish telemetry labels an unknown target without exporting the caller input or loading twice', async () => {
  const f = publishFixture();
  const attributes: unknown[] = [];
  const trace = async <T>(required: { run: (span: { setOutcome(): void }) => T | Promise<T> }, options?: { attributes?: unknown }): Promise<T> => {
    attributes.push(options?.attributes);
    return required.run({ setOutcome() {} });
  };
  const deps = { ...f.deps, tracker: { ...f.tracker, trace: trace as typeof f.tracker.trace } };
  const refused = await publishStaticSite(deps, { ...f.input, config: { target: 'private-slug' } });
  expect(refused).toMatchObject({ ok: false, code: 'INVALID_CONFIG' });
  expect((await publishStaticSite(deps, f.input)).ok).toBe(true);
  expect(attributes).toEqual([{ 'publish.target': 'unknown' }, { 'publish.target': f.target.descriptor.id }]);
  expect(f.loadDeployTargets).toHaveBeenCalledTimes(2);
});

test('a missing key is explained to the person without assistant instructions', async () => {
  const f = publishFixture();
  f.resolve.mockResolvedValueOnce({ ok: false, reason: 'No publishing key is saved.' });
  const result = await publishStaticSite(f.deps, f.input);
  expect(result).toMatchObject({ ok: false, code: 'NO_CREDENTIALS_CONFIGURED',
    message: 'No publishing key is saved. If this site has no saved publishing key, choose one you have already saved or add a new one, then publish again.' });
  expect((result as { message: string }).message).not.toMatch(/credential_|FIRST|Never ask|the person/);
});
