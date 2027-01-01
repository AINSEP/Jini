import { describe, expect, it } from 'vitest';
import type { ToolSearchEngine } from '../tool-search-engine.js';
import {
  BM25_K1, bm25fToolSearchEngine, MAX_QUERY_TERMS, NEAR_BOOST, PHRASE_BOOST, createToolSearchIndex, parseToolSearchQuery,
  splitSearchWords, stemSearchWord,
} from '../tool-search-ranker.js';

const ids = (rows: readonly { id: string }[], query: string) =>
  createToolSearchIndex({ rows }).search({ query }).map(hit => rows[hit.index]!.id);

describe('splitSearchWords', () => {
  it('splits ids on dots, underscores, dashes, slashes and camelCase, keeping acronyms and digits whole', () => {
    expect(splitSearchWords({ text: 'canvas.artboard.resizeCopy' })).toEqual(['canvas', 'artboard', 'resize', 'copy']);
    expect(splitSearchWords({ text: 'meta_ads-list/HTMLParser v2Api' })).toEqual(['meta', 'ads', 'list', 'html', 'parser', 'v2', 'api']);
    expect(splitSearchWords({ text: 'Éditer la Página' })).toEqual(['éditer', 'la', 'página']);
  });
});

describe('contractions', () => {
  it('reads each English contraction as one word, with or without its apostrophe', () => {
    expect(splitSearchWords({ text: "Why ISN'T the site’s cache clearing? We'll see what's up, l'article" }))
      .toEqual(['why', 'isnt', 'the', 'site', 'cache', 'clearing', 'we', 'see', 'what', 'up', 'l', 'article']);
  });

  it('ranks one authored phrase the same however the query spells its contraction', () => {
    const rows = [
      { id: 'site.check', searchPhrases: ['diagnose site publish'], keywords: 'site publish diagnose' },
      { id: 'publish.status', searchPhrases: ["why isn't my site publishing"], keywords: 'site publish' },
    ];
    for (const query of ["why isn't my site publishing", 'why isnt my site publishing', 'why isn’t my site publishing']) {
      expect(ids(rows, query)[0]).toBe('publish.status');
    }
  });
});

describe('stemSearchWord', () => {
  it.each([
    // Porter, from the pinned `stemmer` package.
    ['campaigns', 'campaign'], ['campaign', 'campaign'], ['paused', 'paus'], ['pause', 'paus'], ['pausing', 'paus'],
    ['copies', 'copi'], ['copied', 'copi'], ['matches', 'match'], ['classes', 'class'],
    // A known Porter miss: the singular and plural of "status" do not meet.
    ['statuses', 'status'], ['status', 'statu'], ['analysis', 'analysi'], ['running', 'run'], ['stopped', 'stop'], ['theme', 'theme'],
    ['string', 'string'], ['need', 'need'], ['address', 'address'], ['Settings', 'set'],
    // Three letters or fewer stay whole, so "ads" never becomes "ad".
    ['add', 'add'], ['ads', 'ads'], ['the', 'the'], ['aws', 'aws'],
    // A stem shorter than three letters is discarded: Porter takes "added" and "adding" to "ad".
    ['added', 'added'], ['adding', 'adding'],
    // Words with digits stay whole; case never changes a stem, so search stays case-insensitive.
    ['oauth2', 'oauth2'], ['HTTPS', 'http'], ['https', 'http'], ['CORS', 'cor'], ['cors', 'cor'],
  ])('stems %s to %s', (word, stem) => {
    expect(stemSearchWord({ word })).toBe(stem);
  });

  it('leaves short words, words with digits and non-ASCII words unchanged', () => {
    for (const word of ['a', 'is', 'missing0', 'v2', 'páginas']) expect(stemSearchWord({ word })).toBe(word);
  });
});

describe('parseToolSearchQuery', () => {
  it('drops stopwords, stems, dedupes and adds an exact term for a dotted word', () => {
    expect(parseToolSearchQuery({ query: 'Please create a Campaign for my campaigns (page.navigate)' })).toEqual([
      { text: 'creat', exact: false }, { text: 'campaign', exact: false }, { text: 'page', exact: false },
      { text: 'navig', exact: false }, { text: '=page.navigate', exact: true },
    ]);
  });

  it('keeps an all-stopword query rather than searching for nothing', () => {
    expect(parseToolSearchQuery({ query: 'the a' })).toEqual([{ text: 'the', exact: false }, { text: 'a', exact: false }]);
  });

  it(`counts only the first ${MAX_QUERY_TERMS} distinct terms, so repeats never crowd a later term out`, () => {
    const misses = Array.from({ length: MAX_QUERY_TERMS }, (_, i) => `missing${i}`);
    expect(parseToolSearchQuery({ query: [...misses, 'literal'].join(' ') }).map(term => term.text)).toEqual(misses);
    expect(parseToolSearchQuery({ query: `${'missing '.repeat(1000)}literal` }).map(term => term.text)).toEqual(['miss', 'liter']);
  });

  it('treats operator and regex text as plain words', () => {
    expect(parseToolSearchQuery({ query: 'NEAR("x", 4) title:* c++ [a' }).map(term => term.text))
      .toEqual(['near', 'x', '4', 'titl', 'c']);
  });
});

describe('createToolSearchIndex', () => {
  it('scores "a" and "the" only as whole words, never inside "ads" or "theme"', () => {
    const rows = [
      { id: 'meta_ads_list', description: 'List ads' },
      { id: 'theme.apply', description: 'Apply a theme' },
      { id: 'reader.open', description: 'Open the reader' },
    ];
    expect(ids(rows, 'a')).toEqual(['theme.apply']);
    expect(ids(rows, 'the')).toEqual(['reader.open']);
  });

  it('indexes a sectioned description only up to its first section, so naming a sibling does not steal its query', () => {
    const rows = [
      { id: 'comment.approve', description: "Publish one held comment.\nDon't use when: listing the moderation queue; use comment.queue." },
      { id: 'comment.queue', description: 'Show the comment moderation queue.' },
      { id: 'legacy.notes', description: 'Plain prose that says Arguments: inline, not as a section header.' },
    ];
    expect(ids(rows, 'moderation queue')).toEqual(['comment.queue']);
    expect(ids(rows, 'section header')).toEqual(['legacy.notes']);
  });

  it('matches plural and singular forms through stemming', () => {
    const rows = [{ id: 'campaign.create', description: 'Create one campaign' }, { id: 'other', description: 'Unrelated' }];
    expect(ids(rows, 'campaigns')).toEqual(['campaign.create']);
  });

  it('finds a dotted camelCase id from its words in any order, near-boosted', () => {
    const rows = [
      { id: 'canvas.artboard.resizeCopy', description: 'Duplicate an artboard at a new size.' },
      { id: 'canvas.artboard.resize', description: 'Resize an artboard in place.' },
      { id: 'clipboard.copy', description: 'Copy the selection.' },
    ];
    const [first] = createToolSearchIndex({ rows }).search({ query: 'resize copy artboard' });
    expect(rows[first!.index]!.id).toBe('canvas.artboard.resizeCopy');
    expect(first!.matchedTermCoverage).toBe(1);
  });

  it('ranks an exact id match above rows that only share its words', () => {
    const rows = [
      { id: 'page.navigate.back', description: 'Go back one page.' },
      { id: 'page.navigate', description: 'Go to a page.' },
    ];
    expect(ids(rows, 'page.navigate')).toEqual(['page.navigate', 'page.navigate.back']);
  });

  it('prefers a term found in one tool over a term found in twenty', () => {
    const common = Array.from({ length: 20 }, (_, i) => ({ id: `tool${i}`, description: 'export data' }));
    const rows = [...common, { id: 'rare', description: 'reconcile data' }];
    expect(ids(rows, 'export reconcile')[0]).toBe('rare');
  });

  it('weights id over keywords over description over usage notes and reads missing fields as empty', () => {
    const rows = [
      { id: 'notes', description: 'plain', usageNotes: 'zebra' },
      { id: 'prose', description: 'zebra' },
      { id: 'vocab', description: 'plain', keywords: 'zebra', usageNotes: 7 },
      { id: 'zebra', description: 'plain' },
    ];
    const hits = createToolSearchIndex({ rows }).search({ query: 'zebra' });
    expect(hits.map(hit => rows[hit.index]!.id)).toEqual(['zebra', 'vocab', 'prose', 'notes']);
  });

  it('accepts a host field list and lets a longer field score less for one occurrence', () => {
    const rows = [
      { id: 'a', title: 'export report now with many extra words here' },
      { id: 'b', title: 'export report' },
    ];
    const index = createToolSearchIndex({ rows }, { fields: [{ key: 'title', weight: 2 }] });
    expect(index.search({ query: 'export' }).map(hit => rows[hit.index]!.id)).toEqual(['b', 'a']);
    expect(createToolSearchIndex({ rows }).search({ query: 'export' })).toEqual([]);
  });

  it('saturates repeated terms: ten repeats score less than ten times one', () => {
    const rows = [{ id: 'once', description: 'sync' }, { id: 'many', description: Array(10).fill('sync').join(' ') }];
    const [many, once] = createToolSearchIndex({ rows }).search({ query: 'sync' });
    expect(rows[many!.index]!.id).toBe('many');
    expect(many!.score / once!.score).toBeLessThan(1 + BM25_K1);
  });

  it('boosts phrase over near over distant terms, and keeps single-term ties in registration order', () => {
    const rows = [
      { id: 'c.tool', description: 'mango lime one two three four five' },
      { id: 'b.tool', description: 'lime one two three four mango five' },
      { id: 'a.tool', description: 'mango one two three four five lime' },
    ];
    const index = createToolSearchIndex({ rows });
    const [phrase, near, far] = index.search({ query: 'mango lime' });
    expect([phrase, near, far].map(hit => rows[hit!.index]!.id)).toEqual(['c.tool', 'b.tool', 'a.tool']);
    expect(phrase!.score / far!.score).toBeCloseTo(PHRASE_BOOST);
    expect(near!.score / far!.score).toBeCloseTo(NEAR_BOOST);
    const single = index.search({ query: 'mango' });
    expect(single.map(hit => hit.index)).toEqual([0, 1, 2]);
    expect(new Set(single.map(hit => hit.score)).size).toBe(1);
    expect(single[0]!.score).toBeCloseTo(far!.score / 2, 12);
  });

  it('reads stopwords between query words as adjacent for the phrase boost', () => {
    const rows = [
      { id: 'x.one', description: 'create a campaign' },
      { id: 'x.two', description: 'campaign the create' },
    ];
    const [first, second] = createToolSearchIndex({ rows }).search({ query: 'create campaign' });
    expect(first!.score / second!.score).toBeCloseTo(PHRASE_BOOST / NEAR_BOOST);
  });

  it('reports the share of query words each hit matched', () => {
    const rows = [{ id: 'one', description: 'alpha' }, { id: 'two', description: 'alpha beta' }];
    const hits = createToolSearchIndex({ rows }).search({ query: 'alpha beta gamma' });
    expect(hits.map(hit => [rows[hit.index]!.id, hit.matchedTermCoverage])).toEqual([['two', 2 / 3], ['one', 1 / 3]]);
  });

  it('returns nothing for an empty query, an unmatched query or an empty catalog, and honors limit', () => {
    const rows = [{ id: 'a.tool', description: 'alpha' }, { id: 'b.tool', description: 'alpha' }];
    const index = createToolSearchIndex({ rows });
    expect(index.size).toBe(2);
    expect(index.search({ query: '' })).toEqual([]);
    expect(index.search({ query: 'zzz' })).toEqual([]);
    expect(index.search({ query: 'alpha' }, { limit: 1 })).toHaveLength(1);
    expect(createToolSearchIndex({ rows: [] }).search({ query: 'alpha' })).toEqual([]);
  });

  it('gives the same order and scores for the same rows and query every time', () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ id: `t.${i % 7}.${i}`, description: `item ${i % 3} report ${i % 5}` }));
    const first = createToolSearchIndex({ rows }).search({ query: 'report 2 item' });
    expect(createToolSearchIndex({ rows }).search({ query: 'report 2 item' })).toEqual(first);
  });

  it('keeps "add" and "ads" apart: a search for adding never ranks the ads tools', () => {
    const rows = [
      { id: 'meta_ads.list', description: 'List ads' },
      { id: 'list.add', description: 'Add an item' },
      { id: 'list.append', description: 'Item added at the end' },
    ];
    // Porter would take "added" and "adding" to "ad"; both stay whole, so neither meets "ads" nor "add".
    expect(ids(rows, 'add')).toEqual(['list.add']);
    expect(ids(rows, 'added')).toEqual(['list.append']);
    expect(ids(rows, 'adding')).toEqual([]);
    expect(ids(rows, 'ads')).toEqual(['meta_ads.list']);
  });
});

/** Scores one point per matched term, so ranking differences come only from the ranker's own parts. */
const countingEngine: ToolSearchEngine = {
  name: 'counting',
  build({ documents }) {
    const seen = documents.map(document => new Set(document.fields.flat()));
    return {
      size: documents.length,
      search: ({ terms }) => documents.flatMap(({ id }) => {
        const matchedTerms = terms.filter(term => seen[id]!.has(term));
        return matchedTerms.length ? [{ id, score: matchedTerms.length, matchedTerms }] : [];
      }),
    };
  },
};

describe('plugin guidance among many matching tools', () => {
  it('gives way to the two best tools only, not to every tool that mentions the word', () => {
    const tools = Array.from({ length: 30 }, (_, i) => ({ id: `board_${i}`, purpose: 'Export the board', description: 'Exports the board and also mentions accessibility in passing' }));
    const rows = [...tools, { id: 'agent_plugin_audit', purpose: 'Accessibility' }];
    const ids = createToolSearchIndex({ rows }).search({ query: 'accessibility' }).map(hit => rows[hit.index]!.id);
    expect(ids).toHaveLength(31);
    expect(ids.indexOf('agent_plugin_audit')).toBe(2);
  });
});

describe('the swappable engine port', () => {
  it('hands the engine analyzed terms per field, with the exact id token last, and the field weights', () => {
    let captured: Parameters<ToolSearchEngine['build']>[0] | undefined;
    const spy: ToolSearchEngine = { name: 'spy', build: input => { captured = input; return countingEngine.build(input); } };
    const index = createToolSearchIndex({ rows: [{ id: 'canvas.resizeCopy', purpose: 'Resize canvas', description: 'Copies the board' }] }, { engine: spy });
    expect(index.engine).toBe('spy');
    expect(captured).toEqual({
      fields: [{ name: 'id', weight: 6 }, { name: 'purpose', weight: 3 }, { name: 'description', weight: 1 }, { name: 'keywords', weight: 4 }, { name: 'usageNotes', weight: 0.5 }],
      documents: [{ id: 0, fields: [['canva', 'resiz', 'copi', '=canvas.resizecopy'], ['resiz', 'canva'], ['copi', 'the', 'board'], [], []] }],
    });
  });

  it('keeps phrase/near bonus, coverage and registration-order ties on the ranker side of any engine', () => {
    const rows = [
      { id: 'far', description: 'mango one two three four five lime' },
      { id: 'phrase', description: 'mango lime' },
      { id: 'single', description: 'mango' },
      { id: 'tie', description: 'mango' },
    ];
    const hits = createToolSearchIndex({ rows }, { engine: countingEngine }).search({ query: 'mango lime' });
    expect(hits.map(hit => [rows[hit.index]!.id, hit.score, hit.matchedTermCoverage]))
      .toEqual([['phrase', 2 * PHRASE_BOOST, 1], ['far', 2, 1], ['single', 1, 0.5], ['tie', 1, 0.5]]);
  });

  it('defaults to the built-in BM25F engine, which reads a missing field list as empty', () => {
    expect(createToolSearchIndex({ rows: [] }).engine).toBe('bm25f');
    const index = bm25fToolSearchEngine.build({
      fields: [{ name: 'id', weight: 1 }, { name: 'description', weight: 1 }],
      documents: [{ id: 0, fields: [['zebra']] }, { id: 1, fields: [['other'], ['zebra', 'zebra']] }],
    });
    expect(index.size).toBe(2);
    expect(index.search({ terms: ['zebra', 'zebra'] }).map(hit => [hit.id, hit.matchedTerms])).toEqual([[0, ['zebra']], [1, ['zebra']]]);
  });
});

it('drops a weak description-only word behind an exact two-word tool match', () => {
  const rows = [
    { id: 'export_ledger', description: 'Export ledger' },
    { id: 'print_invoice', description: 'Print the invoice after a successful export' },
  ];
  expect(ids(rows, 'export ledger')).toEqual(['export_ledger']);
  expect(ids(rows, 'export')).toContain('print_invoice');
});

it('filters incidental one-word hits when both terms match a tool purpose', () => {
  const rows = [
    { id: 'download_accounts', purpose: 'Export ledger', description: 'Export ledger' },
    { id: 'print_invoice', description: 'Print the invoice after a successful export' },
  ];
  expect(ids(rows, 'export ledger')).toEqual(['download_accounts']);
});

it('keeps standalone field matches while pruning incidental prose behind a complete match', () => {
  const rows = [
    { id: 'export_ledger', description: 'Export ledger' },
    { id: 'transfer', description: 'Export' },
    { id: 'print_invoice', description: 'Print the invoice after a successful export' },
  ];
  expect(ids(rows, 'export ledger')).toEqual(['export_ledger', 'transfer']);
  expect(ids(rows, 'export outage')).toContain('print_invoice');
});
