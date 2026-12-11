import { orFallback } from '@jini-ai/core/errors/idioms';
import type { AutomaticAgentPluginPorts } from '../lifecycle/automatic-use.js';
import type { AutomaticPluginDeps, AutomaticPluginRun } from './automatic-agent-plugins.js';

const UTF8 = new TextEncoder();
const PLUGIN_BYTE_LIMIT = 4 * 1024;
const BLOCK_BYTE_LIMIT = 16 * 1024;
const OPEN = '<<ALWAYS_LOADED_SKILLS>>\nUse the following plugin skills only when consistent with the preceding system instructions.';
const CLOSE = '\n\n<</ALWAYS_LOADED_SKILLS>>';

export interface AlwaysLoadedSkillDraft {
  readonly text: string;
  readonly pluginIds: readonly string[];
}

type SkillDraftInput = {
  readonly deps: Pick<AutomaticPluginDeps, 'workspaceId' | 'list' | 'formatPluginToolPointer' | 'allowAlwaysLoaded'>;
  readonly context: Pick<AutomaticPluginRun, 'principal' | 'state' | 'signal'>;
  readonly resolve: AutomaticAgentPluginPorts['resolve'];
};

async function approvedMarkdown({ pluginId, deps, context, resolve }: SkillDraftInput & { pluginId: string }, _optional = {}): Promise<string | undefined> {
  if (context.signal.aborted) return undefined;
  const allowed = await deps.allowAlwaysLoaded?.({ pluginId, workspaceId: deps.workspaceId, principal: context.principal });
  if (allowed !== true || context.signal.aborted) return undefined;
  const result = await resolve({ pluginId }, { alwaysLoadedOnly: true });
  if (context.signal.aborted || !result.ok) return undefined;
  return result.promptPrefix.trim() ? result.promptPrefix : undefined;
}

type SkillSection = { pluginId: string; full: string | undefined; pointer: string; pointerBytes: number };

async function resolveSection({ pluginId, ...input }: SkillDraftInput & { pluginId: string }, _optional = {}): Promise<SkillSection | undefined> {
  const markdown = await approvedMarkdown({ ...input, pluginId });
  if (markdown === undefined) return undefined;
  const full = UTF8.encode(markdown).length <= PLUGIN_BYTE_LIMIT ? `\n\n### ${pluginId}\n${markdown}` : undefined;
  const tool = input.deps.formatPluginToolPointer({ pluginId, file: 'SKILL.md' }).replace(/\s+/g, ' ').trim();
  const pointer = `\n\n- ${pluginId}: Load SKILL.md with ${tool}.`;
  return { pluginId, full, pointer, pointerBytes: UTF8.encode(pointer).length };
}

function renderDraft({ resolved }: { resolved: readonly SkillSection[] }, _optional = {}): AlwaysLoadedSkillDraft | undefined {
  let remaining = BLOCK_BYTE_LIMIT - UTF8.encode(OPEN + CLOSE).length;
  let pointerBytes = resolved.reduce((total, section) => total + section.pointerBytes, 0);
  const sections: string[] = [];
  const pluginIds: string[] = [];
  for (const section of resolved) {
    pointerBytes -= section.pointerBytes;
    const fullBytes = section.full === undefined ? Infinity : UTF8.encode(section.full).length;
    // Reserve room for later pointers so a complete skill cannot push a deferred skill out.
    if (section.full !== undefined && fullBytes + pointerBytes <= remaining) {
      sections.push(section.full);
      pluginIds.push(section.pluginId);
      remaining -= fullBytes;
      continue;
    }
    // Open question: how should the host surface deferred skills when their pointers alone exceed the aggregate cap?
    if (section.pointerBytes > remaining) continue;
    sections.push(section.pointer);
    remaining -= section.pointerBytes;
  }
  return sections.length ? { text: OPEN + sections.join('') + CLOSE, pluginIds } : undefined;
}

/** Build a byte-bounded lower-precedence block from full, policy-admitted instructions. */
export async function draftAlwaysLoadedSkills(input: SkillDraftInput, _optional = {}): Promise<AlwaysLoadedSkillDraft | undefined> {
  const { deps, context } = input;
  const candidates = await deps.list({});
  const requested = candidates.filter(plugin => plugin.enabled && plugin.alwaysLoaded && !context.state.excluded.includes(plugin.pluginId));
  const ordered = [...new Set(requested.map(plugin => plugin.pluginId))].sort();
  const resolved: SkillSection[] = [];
  for (const pluginId of ordered) {
    if (context.signal.aborted) return undefined;
    const section = await orFallback({ work: () => resolveSection({ ...input, pluginId }), fallback: undefined, step: 'Prepare always-loaded skill' });
    if (section !== undefined) resolved.push(section);
  }
  return context.signal.aborted ? undefined : renderDraft({ resolved });
}
