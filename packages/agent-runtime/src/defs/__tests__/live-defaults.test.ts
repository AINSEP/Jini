import { afterDiscovery, savedChoices } from './previous-models.js';
import { expect, it } from 'vitest';
import { DEFAULT_MODEL_OPTION, validateRuntimeSelection } from '../../models.js';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';
import { claudeAgentDef } from '../claude/index.js';
import { codexAgentDef } from '../codex/index.js';
import { aiderAgentDef } from '../aider/index.js';
import { antigravityAgentDef } from '../antigravity/index.js';
import { codebuddyAgentDef } from '../codebuddy/index.js';
import { cursorAgentDef } from '../cursor-agent/index.js';
import { hermesAgentDef } from '../hermes/index.js';
import { opencodeAgentDef } from '../opencode/index.js';
import { piAgentDef } from '../pi/index.js';
const definitions = [claudeAgentDef, codexAgentDef, aiderAgentDef, antigravityAgentDef, codebuddyAgentDef, cursorAgentDef, hermesAgentDef, opencodeAgentDef, piAgentDef];

it.each(definitions)('offers only the CLI default before discovery for $id', async def => {
  expect(def.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
  const result = await def.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
  expect(result.models).toEqual([]);
});
it.each(definitions)('accepts a saved id for $id while offline', def => {
  const agent = { id: def.id, available: true, authStatus: 'ok' as const, modelsSource: 'fallback' as const,
    supportsCustomModel: !('supportsCustomModel' in def) || def.supportsCustomModel, models: [] };
  expect(validateRuntimeSelection({ agents: [agent], agentId: def.id, modelId: 'saved-id' })).toBeNull();
});

it.each(definitions)('preserves the entire previous catalog on refresh failure for $id', async def => {
  const stale = await afterDiscovery(def);
  expect(stale.models.map(row => row.id)).toEqual(savedChoices(def).slice(1).map(row => row.id));
});
