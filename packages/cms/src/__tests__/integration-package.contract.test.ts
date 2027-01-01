import { expandManifest } from "../../../../scripts/lib/exports-map.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { SqlFormDeliveryRepo, SqlFormPullLeaseRepo, SqlFormSubmissionReceiptRepo } from '../forms/sql/index.js';
import { bindPublishContentTools } from '../publish/content/tool-bindings.js';
import { bindSiteInspectionTools } from '../site-inspection/tool-bindings.js';

const packageRoot = new URL('../../', import.meta.url);
const manifest = expandManifest(JSON.parse(readFileSync(new URL('package.json', packageRoot), 'utf8')), new URL('package.json', packageRoot)) as {
  exports: Record<string, { types: string; import: string; default: string }>;
  jini: { entries: Record<string, string>; isolation: { domains: Record<string, string[]> } };
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional: boolean }>;
};

it('publishes site operations host binding factories with universal runtime metadata', () => {
  expect(typeof bindPublishContentTools).toBe('function');
  expect(typeof bindSiteInspectionTools).toBe('function');
  for (const entry of ['publish/content/tool-bindings', 'site-inspection/tool-bindings']) {
    expect(manifest.jini.entries[`./${entry}`]).toBe('universal');
    expect(manifest.exports[`./${entry}`]).toEqual({
      types: `./dist/${entry}.d.ts`, import: `./dist/${entry}.js`, default: `./dist/${entry}.js`,
    });
  }
});

it('keeps exports and entry runtime metadata synchronized', () => {
  expect(Object.keys(manifest.exports).sort()).toEqual(Object.keys(manifest.jini.entries).sort());
  expect(manifest.jini.entries['./public-http/routes/members/route-binding']).toBe('universal');
  expect(manifest.jini.entries['./public-http/routes/site/media-serving-binding']).toBe('node');
  expect(manifest.jini.entries['./presentation/html']).toBe('universal');
  expect(manifest.jini.entries['./presentation/page-head']).toBe('universal');
  expect(manifest.jini.entries['./forms/result-query']).toBe('universal');
  expect(manifest.jini.entries['./forms/result-flash']).toBe('universal');
  expect(manifest.jini.entries['./public-http/routes/site/pages/response-markup']).toBe('universal');
  expect(manifest.exports['./public-http/routes/site/pages/response-markup']).toEqual({
    types: './dist/public-http/routes/site/pages/response-markup.d.ts',
    import: './dist/public-http/routes/site/pages/response-markup.js',
    default: './dist/public-http/routes/site/pages/response-markup.js',
  });
  expect(manifest.jini.entries['./themes/preview/refresh']).toBe('node');
  expect(manifest.exports['./core/tools']).toEqual({ types: './dist/core/tools/index.d.ts', import: './dist/core/tools/index.js', default: './dist/core/tools/index.js' });
  expect(manifest.jini.entries['./core/tools']).toBe('universal');
  expect(manifest.jini.entries['./media/import']).toBe('universal');
  expect(manifest.jini.entries['./media/site-generation/bindings-contracts']).toBe('universal');
  expect(manifest.exports['./media/site-generation/bindings-contracts']).toEqual({
    types: './dist/media/site-generation/bindings-contracts.d.ts',
    import: './dist/media/site-generation/bindings-contracts.js',
    default: './dist/media/site-generation/bindings-contracts.js',
  });
  expect(manifest.jini.entries['./media/cover-image']).toBe('node');
  // REGRESSION: fails if the removed server entry is restored in either manifest map.
  expect(Object.hasOwn(manifest.exports, './server')).toBe(false);
  expect(Object.hasOwn(manifest.jini.entries, './server')).toBe(false);
  expect(manifest.jini.entries['./media']).toBe('node');
  expect(manifest.jini.entries['./media/node']).toBe('node');
  expect(Object.hasOwn(manifest.jini.entries, './settings/express')).toBe(false);
  expect(Object.hasOwn(manifest.exports, './settings/express')).toBe(false);
  expect(Object.hasOwn(manifest.exports, './http/settings')).toBe(false);
  expect(Object.hasOwn(manifest.jini.entries, './http/settings')).toBe(false);
  // The document-text libraries are optional peers: only their adapter subpaths load them, when a
  // file is read, and a missing one is reported by name. This replaces the earlier rule:
  // > deaf9cc: the document-text extractors' libraries are required, never optional peers (packages/README.md;
  // > scripts/__tests__/optional-peer-contract.test.ts pins cms → mammoth/unpdf as production deps).
  // f7ab5e9e: parse5 is required too — forms/sql, forms/html and forms/express load it at import.
  // P9 C-platform-html-1: @sindresorhus/slugify is required — ./html/site/slug transliterates with it at import.
  // The theme file routes are universal, so they hash file versions with @noble/hashes instead of node:crypto.
  // Media adapters own SVG sanitization and image-operation schema validation.
  expect(manifest.dependencies).toEqual({
    "@jini-ai/core": "workspace:^", "@quirekit/math-omml": "0.3.3",
    jszip: "3.10.2", "mathml-to-latex": "1.8.0", saxes: "5.0.1", htmlparser2: "12.0.0",
    "@noble/hashes": "^2.4.0", "@sindresorhus/slugify": "^3.0.1", parse5: "8.1.1",
    "image-size": "2.3.0", dompurify: "^3.5.0", "@cfworker/json-schema": "^4.1.1",
  });
  expect(manifest.peerDependencies).not.toHaveProperty('@jini-ai/file-processor');
  expect(manifest.peerDependenciesMeta).not.toHaveProperty('@jini-ai/file-processor');
  for (const [library, range] of [["mammoth", "^1.12.3"], ["unpdf", "^1.8.1"]] as const) {
    expect(manifest.peerDependencies[library]).toBe(range);
    expect(manifest.peerDependenciesMeta[library]).toEqual({ optional: true });
  }
  expect(Object.hasOwn(manifest.peerDependencies, "@jini-ai/core")).toBe(false);
  expect(Object.hasOwn(manifest.peerDependenciesMeta, "@jini-ai/core")).toBe(false);
});

it('keeps the folded domain entries and optional adapter peers explicit', () => {
  expect(manifest.jini.entries['./forms']).toBe('universal');
  expect(manifest.jini.entries['./forms/html']).toBe('node');
  expect(manifest.jini.entries['./forms/sql']).toBe('node');
  expect(typeof SqlFormDeliveryRepo).toBe('function');
  expect(typeof SqlFormPullLeaseRepo).toBe('function');
  expect(typeof SqlFormSubmissionReceiptRepo).toBe('function');
  expect(manifest.jini.entries['./forms/express']).toBe('node');
  expect(manifest.jini.entries["./comments"]).toBe("universal");
  expect(manifest.jini.entries["./comments/sql"]).toBe("node");
  expect(manifest.jini.entries["./comments/express"]).toBe("node");
  expect(manifest.exports["./comments"]).toEqual({types: "./dist/comments/index.d.ts", import: "./dist/comments/index.js", default: "./dist/comments/index.js"});
  expect(manifest.exports["./comments/sql"]).toEqual({types: "./dist/comments/sql/repo.d.ts", import: "./dist/comments/sql/repo.js", default: "./dist/comments/sql/repo.js"});
  expect(manifest.exports["./comments/express"]).toEqual({types: "./dist/comments/express/submit-handler.d.ts", import: "./dist/comments/express/submit-handler.js", default: "./dist/comments/express/submit-handler.js"});
  expect(manifest.jini.isolation.domains.comments).toEqual(["src/comments"]);
  assert.ok(manifest.peerDependenciesMeta["kysely"]);
  expect(manifest.peerDependenciesMeta["kysely"].optional).toBe(true);
  assert.ok(manifest.peerDependenciesMeta["express"]);
  expect(manifest.peerDependenciesMeta["express"].optional).toBe(true);
  expect(manifest.jini.entries["./redirects"]).toBe("universal");
  expect(manifest.jini.entries["./redirects/sql"]).toBe("node");
  assert.ok(manifest.exports["./redirects"]);
  expect(manifest.exports["./redirects"].types).toBe("./dist/redirects/index.d.ts");
  assert.ok(manifest.exports["./redirects/sql"]);
  expect(manifest.exports["./redirects/sql"].types).toBe("./dist/redirects/sql/index.d.ts");
  expect(manifest.jini.isolation.domains.redirects).toEqual(["src/redirects"]);
  expect(manifest.jini.entries['./seo']).toBe('universal');
  expect(manifest.jini.entries['./seo/cover-image']).toBe('node');
  expect(manifest.jini.entries['./widgets']).toBe('universal');
  expect(manifest.jini.entries['./widgets/markers']).toBe('universal');
  expect(manifest.jini.entries['./widgets/html']).toBe('node');
  expect(manifest.jini.entries['./widgets/resolvers']).toBe('universal');
  expect(manifest.jini.entries['./widgets/sql']).toBe('node');
  expect(Object.hasOwn(manifest.peerDependencies, 'parse5')).toBe(false);
  expect(Object.hasOwn(manifest.peerDependenciesMeta, 'parse5')).toBe(false);
  expect(manifest.peerDependenciesMeta['kysely']?.optional).toBe(true);
  expect(manifest.jini.isolation.domains.widgets).toEqual(['src/widgets']);
});

it('exposes the taxonomy, field length and media HTML leaves', () => {
  expect(manifest.exports['./taxonomy/render-entry'], 'taxonomy rendering resolves to its existing leaf').toEqual({
    types: './dist/taxonomy/render-entry.d.ts',
    import: './dist/taxonomy/render-entry.js',
    default: './dist/taxonomy/render-entry.js',
  });
  expect(manifest.exports['./forms/field-length-caps'], 'field length caps resolve to their existing leaf').toEqual({
    types: './dist/forms/field-length-caps.d.ts',
    import: './dist/forms/field-length-caps.js',
    default: './dist/forms/field-length-caps.js',
  });
  expect(manifest.exports['./widgets/html/media-html'], 'media HTML resolves to its existing leaf').toEqual({
    types: './dist/widgets/html/media-html.d.ts',
    import: './dist/widgets/html/media-html.js',
    default: './dist/widgets/html/media-html.js',
  });
});

it('gives every public export a source target for a subsequent clean build', () => {
  // PARITY: each advertised entry must still resolve to an actual source module after moves.
  const missing: string[] = [];
  for (const [subpath, target] of Object.entries(manifest.exports)) {
    // A React leaf compiles from `.tsx`; either source extension is a real module.
    const source = target.import.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '');
    if (!['.ts', '.tsx'].some(extension => existsSync(new URL(source + extension, packageRoot)))) missing.push(subpath);
    expect(target.default).toBe(target.import);
    expect(target.types).toBe(target.import.replace(/\.js$/, '.d.ts'));
  }
  expect(missing).toEqual([]);
});

it('exposes rendering leaves without replacing the compatibility barrels', () => {
  const leaves = {
    'forms/html-render': 'universal',
    'forms/submission-attempts': 'universal',
    'widgets/page-embed-types': 'universal',
    'widgets/html/html-embeds': 'node',
    'widgets/html/gallery-render': 'universal',
    'navigation/types': 'universal',
    'navigation/dropdown': 'universal',
    'navigation/href': 'universal',
    'media/slug': 'universal',
  };
  for (const [leaf, runtime] of Object.entries(leaves)) {
    expect(manifest.jini.entries[`./${leaf}`]).toBe(runtime);
    expect(manifest.exports[`./${leaf}`]).toEqual({
      types: `./dist/${leaf}.d.ts`, import: `./dist/${leaf}.js`, default: `./dist/${leaf}.js`,
    });
  }
  for (const barrel of ['./forms', './widgets', './widgets/html', './navigation', './media']) {
    expect(Object.hasOwn(manifest.exports, barrel)).toBe(true);
  }
});
