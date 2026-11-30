import { describe, expect, it } from 'vitest';
import { duplicateManifestExportKeys } from '../lib/package-sources.js';

describe('manifest export keys', () => {
  it('rejects repeated export and isolation keys in the raw manifest', () => {
    const file = 'packages/example/package.json';
    const source = `{
      "exports": {
        "./resource-monitor": { "types": "./dist/index.d.ts", "import": "./dist/index.js" },
        "./resource-monitor": { "types": "./dist/index.d.ts", "import": "./dist/index.js" }
      },
      "jini": {
        "entries": {
          "./resource-monitor": "browser",
          "./resource-monitor": "browser"
        }
      }
    }`;
    expect(duplicateManifestExportKeys({ file, source })).toEqual([
      `${file}: duplicate exports key "./resource-monitor"`,
      `${file}: duplicate jini.entries key "./resource-monitor"`,
    ]);
  });

  it('allows a subpath once per map and conditions in distinct export objects', () => {
    const source = `{
      "exports": {
        "./resource-monitor": { "types": "./dist/index.d.ts", "import": "./dist/index.js" },
        "./other": { "types": "./dist/other.d.ts", "import": "./dist/other.js" }
      },
      "jini": { "entries": { "./resource-monitor": "browser", "./other": "browser" } }
    }`;
    expect(duplicateManifestExportKeys({ file: 'packages/example/package.json', source })).toEqual([]);
  });

  it('rejects repeated conditions inside subpaths and array alternatives', () => {
    const file = 'packages/example/package.json';
    const source = `{"exports": {
      ".": {"node": {"types": "./old.d.ts", "types": "./new.d.ts"}},
      "./fallback": [{"import": "./old.js", "import": "./new.js"}]
    }}`;
    expect(duplicateManifestExportKeys({ file, source })).toEqual([
      `${file}: duplicate exports["."]["node"] key "types"`,
      `${file}: duplicate exports["./fallback"][0] key "import"`,
    ]);
  });

  it('rejects repeated containers before JSON parsing discards a public map', () => {
    const file = 'packages/example/package.json';
    const source = `{
      "exports": {"./old": "./old.js"}, "exports": {"./new": "./new.js"},
      "jini": {"entries": {"./old": "node"}, "entries": {"./new": "node"}}
    }`;
    expect(duplicateManifestExportKeys({ file, source })).toEqual([
      `${file}: duplicate package key "exports"`,
      `${file}: duplicate jini key "entries"`,
    ]);
  });

  it('allows repeated condition names in separate nested branches and ignores unrelated maps', () => {
    const source = `{
      "exports": {".": {"node": {"types": "./node.d.ts"}, "browser": {"types": "./browser.d.ts"}}},
      "scripts": {"build": "old", "build": "new"}
    }`;
    expect(duplicateManifestExportKeys({ file: 'package.json', source })).toEqual([]);
  });
});
