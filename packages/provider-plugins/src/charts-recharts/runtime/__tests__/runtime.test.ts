import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createChartProviderRegistry } from '@jini-ai/ui/charts';
import { mountChart } from '@jini-ai/ui/charts/browser';
import { admitBrowserProviderAssets } from '@jini-ai/plugins/host/node';
import { expect, it, vi } from 'vitest';
import { createRechartsRuntimeSource } from '../index.js';

it('resolves the staged package and admits only browser assets from the reviewed release', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'reviewed-charts-'));
  const version = '1.2.3';
  const bundle = path.join(root, 'plugins/charts-recharts', version);
  const provider = 'export function mount() {}';
  const digest = (text: string) => `sha256-${createHash('sha256').update(text).digest('hex')}`;
  const integrity = { 'client/provider.js': digest(provider), 'client/styles.css': digest('.chart {}') };
  const searchPaths = ['/staged/resources/app.asar', '/staged/resources/runtime'];
  const resolvePackage = vi.fn(() => path.join(root, 'catalog.json'));
  try {
    await mkdir(path.join(bundle, 'client'), { recursive: true });
    await writeFile(path.join(bundle, 'client/provider.js'), provider);
    await writeFile(path.join(bundle, 'client/styles.css'), '.chart {}');
    const { source, approval } = createRechartsRuntimeSource({ release: { version, integrity }, searchPaths }, { resolvePackage })!;
    expect(resolvePackage).toHaveBeenCalledExactlyOnceWith('@jini-ai/provider-plugins/catalog', { paths: searchPaths });
    expect(source.sourceDir).toBe(bundle);
    const record = { id: 'charts-recharts', name: 'Recharts', version, source: 'built-in' as const, status: 'valid' as const, errors: [] };
    const admit = (approvals: typeof approval[]) => admitBrowserProviderAssets({
      record, manifest: source.manifest, pluginRoot: bundle, approvals,
    });
    const withoutPin = await admit([]);
    if (!withoutPin.admitted) throw new Error(withoutPin.reason);
    expect(withoutPin.providers[0]?.declaration).toEqual(approval.browserProviders[0]);
    const result = await admit([approval]);
    expect(result.admitted && new TextDecoder().decode(result.providers[0]!.assets[0]!.readBytes({}))).toBe(provider);
    await writeFile(path.join(bundle, 'client/provider.js'), 'tampered');
    await expect(admit([approval])).resolves.toEqual({ admitted: false, reason: 'INTEGRITY_FAILED' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('renders chart data as a table if the optional package is missing', async () => {
  const runtime = createRechartsRuntimeSource({ release: { version: '1.2.3', integrity: {} }, searchPaths: [] }, {
    resolvePackage: () => { throw Object.assign(new Error('not installed'), { code: 'MODULE_NOT_FOUND' }); },
  });
  expect(runtime).toBeUndefined();
  const element = document.createElement('div');
  const chart = mountChart({
    element, registry: createChartProviderRegistry({ providers: [] }),
    spec: { kind: 'bar', categoryKey: 'month', series: [{ key: 'count' }], data: [{ month: 'Jan', count: 42 }] },
  });
  await chart.ready;
  expect(Array.from(element.querySelectorAll('table tbody td'), cell => cell.textContent)).toEqual(['Jan', '42']);
  chart.destroy({});
});
