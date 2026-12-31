import type { AppearanceSettings } from '../../../packages/theming/dist/index.js';
import type { ProviderProtocol } from '../../../packages/agent-runtime/dist/providers/tool-turn.js';
import type { RecordedActorKind } from '../../../packages/core/dist/contracts/events/ports.js';

const accent = (look: AppearanceSettings) => look.accent?.toLowerCase();
const engines: Record<ProviderProtocol, string> = { openai: '', azure: '', google: '', anthropic: '' };
const actors: Record<RecordedActorKind, string> = {
  owner: '', member: '', agent: '', plugin: '', system: '', visitor: '', unknown: '',
};
void [accent, engines, actors];
