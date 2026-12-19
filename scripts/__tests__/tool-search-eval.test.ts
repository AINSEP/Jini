import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { labelProblems, loadDataset, parseCatalog, parseQueries } from '../tool-search-eval/dataset.js';
import { loadEngineModule, memoryCatalogBaseline } from '../tool-search-eval/engines.js';
import { evaluateEngine } from '../tool-search-eval/evaluate.js';
import { coverage, percentile, queryTerms, summarize, tokenize, toolWords, type QueryOutcome } from '../tool-search-eval/metrics.js';
import { formatReport } from '../tool-search-eval/report.js';
import { FIXTURE_DIR, chooseDataDir, runBenchmark } from '../tool-search-eval/run.js';
import type { EvalEngine, EvalQuery } from '../tool-search-eval/types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tool-search-eval-'));
  temps.push(dir);
  return dir;
}
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function outcome(query: EvalQuery, rankedIds: string[], topHitCoverage: number | null = null): QueryOutcome {
  return { app: 'a', query, rankedIds, latencyMs: 1, topHitCoverage };
}

describe('metrics', () => {
  it('tokenizes ids and drops stopwords from query terms', () => {
    expect(tokenize('vendor_meta-adsCampaignCreate')).toEqual(['vendor', 'meta', 'ads', 'campaign', 'create']);
    expect(queryTerms('Create a campaign for the campaign')).toEqual(['create', 'campaign']);
  });

  it('measures coverage by word prefix in either direction, never inside a word', () => {
    const words = toolWords({ id: 'promo_create', description: 'Start a campaign' });
    expect(coverage('campaigns', words)).toBe(1);
    expect(coverage('camp', words)).toBe(1);
    expect(coverage('ampaign', words)).toBe(0);
    expect(coverage('create refund', words)).toBe(0.5);
    expect(coverage('the a', words)).toBe(0);
  });

  it('computes nearest-rank percentiles', () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 95)).toBe(19);
  });

  it('scores top-1, recall, hit, MRR and wrong-sibling over positive queries only', () => {
    const create: EvalQuery = { query: 'create', expected: ['c'], acceptable: ['c2'], siblings: ['p'], kind: 'sibling' };
    const multi: EvalQuery = { query: 'both', expected: ['x', 'y'], kind: 'ordinary' };
    const summary = summarize([
      outcome(create, ['p', 'c']),
      outcome(create, ['c2']),
      outcome(multi, ['x', 'q', 'r', 's', 't', 'y']),
    ], { fpThreshold: 0.5 });
    expect(summary).toMatchObject({ n: 3, positives: 3, withSiblings: 2, unsupported: 0 });
    expect(summary.top1).toBeCloseTo(2 / 3);
    // create(c in top5)=1, create(c absent, c2 is acceptable only)=0, multi(x only)=0.5
    expect(summary.recall5).toBeCloseTo(0.5);
    expect(summary.hit5).toBe(1);
    expect(summary.mrr10).toBeCloseTo((0.5 + 1 + 1) / 3);
    expect(summary.wrongSiblingTop1).toBe(0.5);
    expect(summary.noMatchFalsePositive).toBeNull();
    expect(summary.unsupportedAnyHit).toBeNull();
  });

  it('counts an unsupported query as a false positive only at or above the coverage threshold', () => {
    const none: EvalQuery = { query: 'nothing', expected: [], kind: 'unsupported' };
    const summary = summarize([outcome(none, []), outcome(none, ['a'], 0.25), outcome(none, ['a'], 0.5)], { fpThreshold: 0.5 });
    expect(summary).toMatchObject({ n: 3, positives: 0, top1: null, recall5: null, mrr10: null, unsupported: 3 });
    expect(summary.noMatchFalsePositive).toBeCloseTo(1 / 3);
    expect(summary.unsupportedAnyHit).toBeCloseTo(2 / 3);
  });
});

describe('dataset', () => {
  it('accepts a bare tool array or a {tools} object and keeps the rest as metadata', () => {
    expect(parseCatalog('[{"id":"a","description":"x"}]', 'f').tools).toEqual([{ id: 'a', description: 'x' }]);
    const parsed = parseCatalog('{"method":"m","tools":[{"id":"a","description":"x","keywords":"k","inputSchema":{}}]}', 'f');
    expect(parsed).toEqual({ tools: [{ id: 'a', description: 'x', keywords: 'k', inputSchema: {} }], meta: { method: 'm' } });
  });

  it('rejects malformed catalogs', () => {
    expect(() => parseCatalog('{"x":1}', 'f')).toThrow(/"tools" array/);
    expect(() => parseCatalog('[{"description":"x"}]', 'f')).toThrow(/non-empty string "id"/);
    expect(() => parseCatalog('[{"id":"a"}]', 'f')).toThrow(/string "description"/);
    expect(() => parseCatalog('[{"id":"a","description":"x","keywords":3}]', 'f')).toThrow(/"keywords" must be a string/);
    expect(() => parseCatalog('[{"id":"a","description":"x"},{"id":"a","description":"y"}]', 'f')).toThrow(/duplicate tool id "a"/);
  });

  it('parses query lines and rejects inconsistent labels', () => {
    expect(parseQueries('{"query":"q","expected":["a"],"kind":"ordinary","note":"n"}\n\n', 'f')).toEqual([
      { query: 'q', expected: ['a'], kind: 'ordinary', note: 'n' },
    ]);
    expect(() => parseQueries('{"query":"q","expected":[],"kind":"ordinary"}', 'f')).toThrow(/must go together/);
    expect(() => parseQueries('{"query":"q","expected":["a"],"kind":"unsupported"}', 'f')).toThrow(/must go together/);
    expect(() => parseQueries('{"query":"q","expected":["a"],"kind":"weird"}', 'f')).toThrow(/"kind" must be one of/);
    expect(() => parseQueries('{"query":"q","expected":"a","kind":"ordinary"}', 'f')).toThrow(/array of tool ids/);
    expect(() => parseQueries('{"query":" ","expected":[],"kind":"unsupported"}', 'f:1')).toThrow(/non-empty "query"/);
  });

  it('reports labels naming unknown tools or a sibling that is also correct', () => {
    const problems = labelProblems({
      app: 'a', tools: [{ id: 't', description: '' }],
      queries: [{ query: 'q', expected: ['t'], siblings: ['t', 'gone'], kind: 'sibling' }],
    });
    expect(problems).toEqual(['a: "q": unknown tool "gone"', 'a: "q": "t" is both correct and a sibling']);
  });

  it('loads only apps that have both files, and fails loudly on bad labels or a missing layout', () => {
    const dir = tempDir();
    expect(() => loadDataset(dir)).toThrow(/catalogs\/ and queries\//);
    mkdirSync(join(dir, 'catalogs'));
    mkdirSync(join(dir, 'queries'));
    expect(() => loadDataset(dir)).toThrow(/no app has both/);
    writeFileSync(join(dir, 'catalogs', 'lonely.json'), '[]');
    writeFileSync(join(dir, 'catalogs', 'app.json'), '[{"id":"t","description":"d"}]');
    writeFileSync(join(dir, 'queries', 'app.jsonl'), '{"query":"q","expected":["missing"],"kind":"ordinary"}\n');
    expect(() => loadDataset(dir)).toThrow(/unknown tool "missing"/);
    writeFileSync(join(dir, 'queries', 'app.jsonl'), '{"query":"q","expected":["t"],"kind":"ordinary"}\n');
    expect(loadDataset(dir).map(app => app.app)).toEqual(['app']);
  });
});

describe('evaluation', () => {
  const [fixture] = loadDataset(FIXTURE_DIR);

  it('loads the committed synthetic fixture with every query kind', () => {
    expect(fixture?.tools.length).toBe(12);
    expect(new Set(fixture?.queries.map(q => q.kind))).toEqual(new Set(['ordinary', 'paraphrase', 'sibling', 'vendor', 'unsupported']));
  });

  it('gives a perfect oracle perfect scores and a sibling-picker a 100% wrong-sibling rate', async () => {
    if (!fixture) throw new Error('fixture missing');
    const byQuery = new Map(fixture.queries.map(q => [q.query, q]));
    const oracle: EvalEngine = { name: 'oracle', create: () => ({ search: query => (byQuery.get(query)?.expected ?? []).map(id => ({ id, score: 1 })) }) };
    const picker: EvalEngine = {
      name: 'picker',
      create: () => ({ search: async query => (byQuery.get(query)?.siblings ?? []).map(id => ({ id, score: 1 })) }),
    };
    const good = await evaluateEngine(oracle, [fixture], { fpThreshold: 0.5, limit: 10 });
    expect(good.overall).toMatchObject({ top1: 1, recall5: 1, hit5: 1, mrr10: 1, wrongSiblingTop1: 0, noMatchFalsePositive: 0, unsupportedAnyHit: 0 });
    expect(Object.keys(good.byKind)).toEqual(['ordinary', 'paraphrase', 'sibling', 'vendor', 'unsupported']);
    expect(good.queries.every(q => q.firstRelevantRank === 1 || q.kind === 'unsupported')).toBe(true);
    const bad = await evaluateEngine(picker, [fixture], { fpThreshold: 0.5, limit: 10 });
    expect(bad.overall.wrongSiblingTop1).toBe(1);
    expect(bad.overall.top1).toBe(0);
  });

  it('runs the memory-catalog baseline on the fixture and reports timing for every app', async () => {
    const result = await runBenchmark({ dataDir: FIXTURE_DIR, engines: [memoryCatalogBaseline], fpThreshold: 0.5, limit: 10 });
    const [report] = result.engines;
    expect(result.apps).toEqual([expect.objectContaining({ app: 'synthetic-shop', tools: 12, queries: 11 })]);
    expect(report?.engine).toBe('memory-catalog-baseline');
    expect(Object.keys(report?.buildMs ?? {})).toEqual(['synthetic-shop']);
    expect(report?.queries).toHaveLength(11);
    for (const value of [report?.overall.top1, report?.overall.recall5, report?.overall.noMatchFalsePositive]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    const text = formatReport(result.engines, { fpThreshold: 0.5 });
    expect(text).toContain('== memory-catalog-baseline');
    expect(text).toContain('kind:vendor');
    expect(text).toContain('leaderboard (noMatchFP threshold 0.5)');
  });

  it('chooses an explicit data path first and the fixture when asked', () => {
    expect(chooseDataDir({ data: '/x/y' })).toBe('/x/y');
    expect(chooseDataDir({ fixture: true })).toBe(FIXTURE_DIR);
  });

  it('loads candidate engines from a module and rejects a module without one', async () => {
    const [floor] = await loadEngineModule(join(HERE, '../tool-search-eval/example-engine.mjs'));
    expect(floor?.name).toBe('registration-order-floor');
    const index = await floor?.create([{ id: 'a', description: '' }, { id: 'b', description: '' }]);
    expect(await index?.search('anything', 1)).toEqual([{ id: 'a', score: 2 }]);
    await expect(loadEngineModule(join(HERE, '../tool-search-eval/types.ts'))).rejects.toThrow(/must be an engine/);
  });
});
