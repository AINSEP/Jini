import type * as FsPromises from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { captureStaticSite, type ExportReport, type StaticCopyHost, type StaticSitePorts } from '../static-copy.js';

// Fault only OS allocation/removal; the packager and ordinary filesystem work stay real.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, mkdtemp: vi.fn(actual.mkdtemp), rm: vi.fn(actual.rm) };
});
afterEach(() => { vi.mocked(mkdtemp).mockReset(); vi.mocked(rm).mockReset(); vi.restoreAllMocks(); });

const host: StaticCopyHost = { tempPrefix: 'static-copy-fault-', fileStem: () => 'site',
  sourceEdits: { elements: () => [], attribute: () => undefined, escapeHtml: ({ text }) => text,
    editedHtml: ({ html }) => html } };
const report: ExportReport = { outputDir: '/unused', routes: { succeeded: [
  { path: '/', kind: 'home', outputFile: 'index.html', data: 'A plain page' },
], failed: [] }, assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [] };

function ports(_required: Record<string, never>): StaticSitePorts {
  return { now: () => new Date('2026-01-02T03:04:05Z'),
    context: async () => ({ name: 'Site', slug: 'site', theme: 'basic', timeZone: 'UTC' }),
    render: async () => report };
}

it('omits the static copy before context or filesystem work when no renderer is available', async () => {
  const context = vi.fn(async () => ({ name: 'Site', slug: 'site', theme: 'basic' }));
  expect(await captureStaticSite({ host, ports: { now: () => new Date(0), context } })).toEqual({ reason: 'Static exporter is unavailable in this context.' });
  expect(context).not.toHaveBeenCalled();
  expect(mkdtemp).not.toHaveBeenCalled();
  expect(rm).not.toHaveBeenCalled();
});

it('reports allocation failure without rendering or attempting to remove an unallocated directory', async () => {
  vi.mocked(mkdtemp).mockRejectedValueOnce(new Error('scratch unavailable'));
  const render = vi.fn(async () => report);
  expect(await captureStaticSite({ host, ports: { ...ports({}), render } })).toEqual({ reason: 'Error: scratch unavailable' });
  expect(render).not.toHaveBeenCalled();
  expect(rm).not.toHaveBeenCalled();
});

it('reports cleanup failure instead of handing out a successful download', async () => {
  const actual = await vi.importActual<typeof FsPromises>('node:fs/promises');
  vi.mocked(mkdtemp).mockImplementationOnce(actual.mkdtemp);
  vi.mocked(rm).mockRejectedValueOnce(new Error('folder busy'));
  let outputDir = '';
  try {
    const result = await captureStaticSite({ host, ports: { ...ports({}), render: async required => { outputDir = required.outputDir; return report; } } });
    expect(result).toEqual({ reason: 'Static render cleanup failed: Error: folder busy' });
    expect(outputDir).not.toBe('');
    expect(rm).toHaveBeenCalledExactlyOnceWith(outputDir, { recursive: true, force: true });
  } finally { await actual.rm(outputDir, { recursive: true, force: true }); }
});

it('discloses a renderer withdrawn while site context was loading', async () => {
  const actual = await vi.importActual<typeof FsPromises>('node:fs/promises');
  vi.mocked(mkdtemp).mockImplementationOnce(actual.mkdtemp);
  vi.mocked(rm).mockImplementationOnce(actual.rm);
  const changing = ports({});
  changing.context = async () => {
    delete changing.render;
    return { name: 'Site', slug: 'site', theme: 'basic', timeZone: 'UTC' };
  };
  expect(await captureStaticSite({ host, ports: changing })).toEqual({ reason: 'Error: Static export has no renderer' });
  expect(rm).toHaveBeenCalledTimes(1);
});

it('uses the host default time zone when the site has no configured zone', async () => {
  const actual = await vi.importActual<typeof FsPromises>('node:fs/promises');
  vi.mocked(mkdtemp).mockImplementationOnce(actual.mkdtemp);
  vi.mocked(rm).mockImplementationOnce(actual.rm);
  const DateTimeFormat = Intl.DateTimeFormat;
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locales, options) {
    return new DateTimeFormat(locales, { ...options, timeZone: options?.timeZone ?? 'UTC' });
  });
  const result = await captureStaticSite({ host, ports: { ...ports({}),
    context: async () => ({ name: 'Site', slug: 'site', theme: 'basic' }) } });
  if ('reason' in result) throw new Error(result.reason);
  expect(result.metadata.exportedAt).toBe('2026-01-02T03:04:05+00:00');
  expect(result.filename).toBe('site-static-2026-01-02-0304.zip');
});
