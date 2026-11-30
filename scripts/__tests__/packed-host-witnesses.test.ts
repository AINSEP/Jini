import { describe, expect, it } from 'vitest';
import { requirePackedHostWitnesses } from '../lib/packed-host-witnesses.js';

describe('packed host completion witnesses', () => {
  it('accepts both exact completion lines alongside ordinary host output', () => {
    expect(() => requirePackedHostWitnesses({ output:
      'host listening\nMINIMAL_HOST_TOOL_BOUNDARY_OK\nMINIMAL_HOST_BOOT_OK\n',
    })).not.toThrow();
  });

  it.each([
    { output: '', missing: 'MINIMAL_HOST_TOOL_BOUNDARY_OK' },
    { output: 'MINIMAL_HOST_BOOT_OK\n', missing: 'MINIMAL_HOST_TOOL_BOUNDARY_OK' },
    { output: 'MINIMAL_HOST_TOOL_BOUNDARY_OK\n', missing: 'MINIMAL_HOST_BOOT_OK' },
    { output: 'prefix MINIMAL_HOST_TOOL_BOUNDARY_OK suffix\nMINIMAL_HOST_BOOT_OK\n', missing: 'MINIMAL_HOST_TOOL_BOUNDARY_OK' },
  ])('rejects a run missing the exact $missing witness', ({ output, missing }) => {
    expect(() => requirePackedHostWitnesses({ output })).toThrow(`health-boot: entry point did not report ${missing}`);
  });
});
