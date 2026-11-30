import { describe, expect, it } from 'vitest';
import { validateManifest } from '../../manifest.js';
import { manifestHost } from '../support/fixture-bindings.js';

const manifest = {
  id: 'sdk-fixture', name: 'SDK Fixture', version: '1.0.0', sdkRange: '^0.1.0',
  engine: 1, tier: 'tier-3', capabilities: [], hooks: [], fields: [], integrity: {},
};
const rangeError = {
  code: 'MANIFEST_MALFORMED', file: null,
  message: "'sdkRange' must be a non-empty semver range with no empty || alternatives (e.g. ^0.1.0)",
};

function validate(required: { sdkRange: unknown; overrides?: Record<string, unknown> }) {
  return validateManifest({
    ...manifestHost, manifest: { ...manifest, sdkRange: required.sdkRange, ...required.overrides },
    folderName: manifest.id, builtInIds: [],
  });
}

describe('SDK range declarations', () => {
  it.each([null, false, 1, {}, [], '', ' \t\n', 'latest', '^not-a-version', '||', '^0.1.0 ||', '|| ^0.1.0', '^0.1.0 || || ^0.2.0']
    .map(sdkRange => ({ sdkRange })))
  ('rejects malformed or implicit-any range %j', ({ sdkRange }) => {
    expect(validate({ sdkRange }).errors).toEqual([rangeError]);
  });

  it('reports a missing range once through required-key validation', () => {
    const { sdkRange: _sdkRange, ...missing } = manifest;
    const result = validateManifest({ ...manifestHost, manifest: missing, folderName: manifest.id, builtInIds: [] });
    expect(result.errors).toEqual([{
      code: 'MANIFEST_MALFORMED', file: null, message: "missing required manifest field 'sdkRange'",
    }]);
  });

  it.each(['*', '^0.1.0', '^0.1.0 || ^0.2.0', '>=0.1.0 <0.3.0', '0.1.x', '0.1.0 - 0.2.0', '^99.0.0', '>=99.0.0 || *'])
  ('accepts explicit range %s without requiring the current host version to satisfy it', sdkRange => {
    expect(validate({ sdkRange }).errors).toEqual([]);
  });

  it('collects SDK declaration errors alongside other manifest failures', () => {
    expect(validate({ sdkRange: null, overrides: { engine: 999 } }).errors).toEqual([
      rangeError,
      { code: 'ENGINE_UNSUPPORTED', file: null, message: 'engine 999 is not supported by this runtime (supports 1)' },
    ]);
  });
});
