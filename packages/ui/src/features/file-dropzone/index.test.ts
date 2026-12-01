// Smoke test for the feature's public barrel: proves every advertised export
// actually resolves through `index.js` (not just through each source file
// directly, which every other test in this directory exercises).
import { describe, expect, it } from 'vitest';
import * as FileDropzoneFeature from './index.js';

describe('file-dropzone index barrel', () => {
  it('re-exports the component it advertises', () => {
    const runtimeExports = ['FileDropzone'] as const;

    for (const name of runtimeExports) {
      expect(FileDropzoneFeature[name], `expected index.js to export ${name}`).toBeDefined();
    }
  });
});
