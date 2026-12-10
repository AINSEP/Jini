import { expect, it, vi } from 'vitest';
import * as root from '../../../index.js';
import * as core from '../../../core.js';
import * as media from '../index.js';
import * as execution from '../../execution/index.js';

// Any attempt to evaluate the optional vendor peer fails, even when workspace links exist.
vi.mock('@jini-ai/integrations/media-providers/catalog', () => {
  throw new Error('The host did not install the optional integrations peer');
});

// Static imports still fail collection if the peer is evaluated, without timing cold transforms.
it('imports generic UI root, core and feature entries without the integrations peer', () => {
  expect(root.MediaProvidersTab).toBe(media.MediaProvidersTab);
  expect(root.ExecutionTab).toBe(execution.ExecutionTab);
  expect(media.isEntryPresent({ entry: { apiKeyConfigured: true } })).toBe(true);
  expect(media.isEntryPresent({ entry: {} })).toBe(false);
  expect(core.groupPresets({ presets: [] })).toEqual({ protocols: [], gateways: [] });
});
