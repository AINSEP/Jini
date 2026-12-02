import { describe, expect, it } from 'vitest';
import { runTranslationCheckCli, type TranslationCheckPorts } from './i18n-check.js';

function fixture(options: { modules?: Record<string, Record<string, unknown>>; json?: Record<string, unknown> } = {}) {
  const output: string[] = [];
  const modules: Record<string, Record<string, unknown>> = options.modules ?? { 'src/copy-i18n.ts': { COPY: { en: { Save: 'Save' }, es: { Save: 'Guardar' } } } };
  const ports: TranslationCheckPorts = {
    findFiles: async () => Object.keys(modules),
    loadModule: async ({ file }) => modules[file]!,
    readJson: async ({ file }) => options.json?.[file],
    write: ({ text }) => { output.push(text); },
  };
  return { ports, output };
}

describe('i18n-check CLI', () => {
  it('succeeds for a translated exported dictionary', async () => {
    const { ports, output } = fixture();
    expect(await runTranslationCheckCli({ argv: [], ports })).toBe(0);
    expect(output).toEqual(['src/copy-i18n.ts#COPY\nTranslation check: OK']);
  });

  it('fails when the selected locale is absent and accepts a translator dictionary', async () => {
    const { ports, output } = fixture({ modules: { 'x-i18n.ts': { t: Object.assign(() => '', { dictionary: { en: { Save: 'Save' } } }) } } });
    expect(await runTranslationCheckCli({ argv: ['--locales', 'fr'], ports })).toBe(1);
    expect(output).toEqual(['x-i18n.ts#t\nTranslation check: 1\nfr :: "Save" :: Missing key']);
  });

  it('reads English, allowlist and hash manifests by catalog id', async () => {
    const { ports } = fixture({
      modules: { 'x-i18n.ts': { COPY: { es: { URL: 'URL' } } } },
      json: { english: { 'x-i18n.ts#COPY': { URL: 'URL' } }, allow: { URL: ['es'] }, hashes: { 'x-i18n.ts#COPY': { es: { URL: 'custom' } } } },
    });
    expect(await runTranslationCheckCli({ argv: ['--english', 'english', '--allowlist', 'allow'], ports })).toBe(0);
    expect(await runTranslationCheckCli({ argv: ['--english', 'english', '--allowlist', 'allow', '--hashes', 'hashes'], ports })).toBe(1);
  });

  it('fails closed when no matching files or no exported dictionaries are found', async () => {
    expect(await runTranslationCheckCli({ argv: [], ports: fixture({ modules: {} }).ports })).toBe(2);
    const { ports, output } = fixture({ modules: { 'x-i18n.ts': { factory: () => ({ es: {} }) } } });
    expect(await runTranslationCheckCli({ argv: [], ports })).toBe(2);
    expect(output).toEqual(['Error: x-i18n.ts: no-catalog']);
  });

  it.each([['--wat'], ['--locales'], ['--locales', ''], ['--glob', '--help'], ['--locale', 'xx']])('rejects invalid flags %j', async (...argv) => {
    expect(await runTranslationCheckCli({ argv, ports: fixture().ports })).toBe(2);
  });

  it('does not access catalogs for help', async () => {
    const { ports, output } = fixture();
    ports.findFiles = async () => { throw new Error('must not scan'); };
    expect(await runTranslationCheckCli({ argv: ['--help'], ports })).toBe(0);
    expect(output[0]).toContain('--allowlist');
  });

  it('reports loader errors as configuration failures', async () => {
    const { ports, output } = fixture();
    ports.loadModule = async () => { throw new Error('broken import'); };
    expect(await runTranslationCheckCli({ argv: [], ports })).toBe(2);
    expect(output).toEqual(['Error: src/copy-i18n.ts: broken import']);
  });

  it('continues checking remaining files after a load failure', async () => {
    const { ports, output } = fixture();
    ports.findFiles = async () => ['bad-i18n.ts', 'good-i18n.ts'];
    ports.loadModule = async ({ file }) => {
      if (file === 'bad-i18n.ts') throw new Error('broken');
      return { COPY: { en: { Save: 'Save' }, es: { Save: 'Guardar' } } };
    };
    expect(await runTranslationCheckCli({ argv: [], ports })).toBe(2);
    expect(output[1]).toBe('good-i18n.ts#COPY\nTranslation check: OK');
  });

  it('forwards glob, root and loader choices through injected ports', async () => {
    const { ports } = fixture();
    const calls: unknown[] = [];
    ports.findFiles = async (input) => { calls.push(input); return ['copy-i18n.ts']; };
    ports.loadModule = async (input) => { calls.push(input); return { COPY: { en: { Save: 'Save' }, es: { Save: 'Guardar' } } }; };
    expect(await runTranslationCheckCli({ argv: ['--root', '/host', '--glob', 'src/**/*-i18n.ts', '--loader', 'load.mjs'], ports })).toBe(0);
    expect(calls).toEqual([{ root: '/host', patterns: ['src/**/*-i18n.ts'] }, { root: '/host', file: 'copy-i18n.ts', loader: 'load.mjs' }]);
  });

  it('rejects invalid JSON shapes instead of silently dropping the requested policy', async () => {
    const { ports } = fixture({ json: { bad: { Save: 'es' } } });
    expect(await runTranslationCheckCli({ argv: ['--allowlist', 'bad'], ports })).toBe(2);
  });

  it('does not silently omit catalogs with invalid translation values', async () => {
    const { ports } = fixture({ modules: { 'x-i18n.ts': { COPY: { en: { Save: 'Save' }, es: { Save: null } } } } });
    expect(await runTranslationCheckCli({ argv: [], ports })).toBe(2);
  });

  it('deduplicates aliases of the same dictionary', async () => {
    const COPY = { en: { Save: 'Save' }, es: { Save: 'Guardar' } };
    const { ports, output } = fixture({ modules: { 'x-i18n.ts': { COPY, t: Object.assign(() => '', { dictionary: COPY }) } } });
    expect(await runTranslationCheckCli({ argv: [], ports })).toBe(0);
    expect(output).toEqual(['x-i18n.ts#COPY\nTranslation check: OK']);
  });

  it('requires an English source inventory instead of guessing from translations', async () => {
    const { ports, output } = fixture({ modules: { 'x-i18n.ts': { COPY: { es: { Save: 'Guardar' } } } } });
    expect(await runTranslationCheckCli({ argv: [], ports })).toBe(2);
    expect(output).toEqual(['Error: x-i18n.ts: english-required']);
  });

  it.each(['--english', '--hashes'])('requires a valid entry for every checked catalog in %s manifests', async (flag) => {
    const { ports } = fixture({ json: { empty: {}, invalid: { 'src/copy-i18n.ts#COPY': null } } });
    expect(await runTranslationCheckCli({ argv: [flag, 'empty'], ports })).toBe(2);
    expect(await runTranslationCheckCli({ argv: [flag, 'invalid'], ports })).toBe(2);
  });

  it('renders reports in the requested display locale', async () => {
    const { ports, output } = fixture();
    expect(await runTranslationCheckCli({ argv: ['--locale', 'es'], ports })).toBe(0);
    expect(output).toEqual(['src/copy-i18n.ts#COPY\nRevisión de traducciones: Correcto']);
  });
});
