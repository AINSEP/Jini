import { DEFAULT_PROVIDER_PRESETS } from '@jini-ai/integrations/media-providers/catalog';
import { describe, expect, it } from 'vitest';
import * as ExecutionBarrel from '../index.js';

describe('execution tab barrel', () => {
  it('exports the rules functions', () => {
    expect(typeof ExecutionBarrel.groupPresets).toBe('function');
    expect(typeof ExecutionBarrel.isProviderConfigured).toBe('function');
    expect(typeof ExecutionBarrel.isValidApiBaseUrl).toBe('function');
    expect(typeof ExecutionBarrel.missingRequiredFields).toBe('function');
    expect(typeof ExecutionBarrel.nextConfigForAgentModel).toBe('function');
    expect(typeof ExecutionBarrel.nextConfigForAgentReasoning).toBe('function');
    expect(typeof ExecutionBarrel.nextConfigForAgentSelect).toBe('function');
    expect(typeof ExecutionBarrel.nextConfigForPresetSelect).toBe('function');
    expect(typeof ExecutionBarrel.resolveSelectedPreset).toBe('function');
  });

  it('keeps every DEFAULT_PROVIDER_PRESETS entry free of hard-coded model ids', () => {
    // Models are discovered at runtime and the user's saved choice wins (see `ui-defaults.ts`):
    // a pinned id goes stale and silently holds new users on an old generation, so the catalog
    // ships none. This replaces the old id pins, which contradicted that design.
    expect(DEFAULT_PROVIDER_PRESETS.length).toBeGreaterThan(0);
    for (const preset of DEFAULT_PROVIDER_PRESETS) expect(preset.preferredModels, preset.id).toEqual([]);
  });

  it('exports the port fake and every React component', () => {
    expect(typeof ExecutionBarrel.createFakeExecutionPort).toBe('function');
    expect(typeof ExecutionBarrel.ExecutionTab).toBe('function');
    expect(typeof ExecutionBarrel.ByokProviderForm).toBe('function');
    expect(typeof ExecutionBarrel.SearchableModelSelect).toBe('function');
  });
});
