import type { AgentBehaviorSettings } from '@jini-ai/core/settings';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { MutableRunInput } from './launch.js';

export function isNativeChatOverlay({ id, overlay }: { id: string; overlay: string | undefined }): boolean {
  return (id === 'claude' || id === 'codex') && Boolean(overlay?.trim());
}

const runtimeAbilityTools = {
  imageGeneration: ['image_gen'], webSearch: ['WebSearch'], webFetch: ['WebFetch'], fileWrite: ['Write', 'Edit'], shell: ['Bash'],
} as const;

function runtimeAbilityEnabled(ability: keyof typeof runtimeAbilityTools, input: MutableRunInput): boolean {
  const capability = ability === 'webSearch' || ability === 'webFetch' || ability === 'imageGeneration' ? 'web' : ability;
  // An explicit capability deny takes precedence over the runtime's supported feature list.
  if (input.nativeCapabilities?.[capability] === false) return false;
  // The host may deny individual tools even when the corresponding capability is enabled.
  return runtimeAbilityTools[ability].some(tool => !input.disallowedTools?.includes(tool));
}

function runtimeAbilityGuidance(def: RuntimeAgentDef, input: MutableRunInput): string | undefined {
  // A run that disables native tools should receive only the host's own tool guidance.
  if (input.nativeToolAccess === false || input.disableNativeBuiltins) return undefined;
  const abilities = def.runtimeCapabilities?.filter(ability => runtimeAbilityEnabled(ability, input));
  return abilities?.length
    ? `Built-in abilities of this runtime: ${abilities.join(', ')}. Prefer these before paid provider tools when they fit and the current permissions allow them.`
    : undefined;
}

export function overlayWithRuntimeGuidance(hostOverlay: string | null | undefined, def: RuntimeAgentDef, input: MutableRunInput) {
  const hostInstructions = input.filesystemNotice ? `${hostOverlay ?? ''}\n${input.filesystemNotice}\n` : hostOverlay;
  const abilities = runtimeAbilityGuidance(def, input);
  const behavior = agentBehaviorGuidance(input.agentBehavior);
  return abilities || behavior ? [hostInstructions, abilities, behavior].filter(Boolean).join('\n\n') : hostInstructions;
}

function agentBehaviorGuidance(settings: AgentBehaviorSettings | undefined): string | undefined {
  if (!settings) return undefined;
  const browser = settings.askBeforeBrowserPosting
    ? 'Before posting or publishing through your own browser, explain what you intend to post and ask the user for confirmation.'
    : 'You do not need a separate conversational confirmation to post through your own browser. Follow all approval prompts from the tool.';
  const reuse = settings.reuseExistingItem
    ? 'Before creating an item, look for an existing item that fits. Reuse it unless the user asks for a new item.'
    : undefined;
  return [browser, reuse].filter(Boolean).join('\n\n');
}
