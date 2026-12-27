import { useEffect, useState } from 'react';
import type { ChatMessage } from '../../../../core/messages.js';
import { AGENT_PLUGIN_STATE_CHANGED, readAgentPluginChatState, writeAgentPluginChatState, type AgentPluginUsage as Usage } from '../../../../core/agent-plugin-chat-state.js';
import { humanizeToolName } from '../../../../core/run-activity.js';
import { useT } from '../../../hooks/context.js';

type AgentPluginChatState = ReturnType<typeof readAgentPluginChatState>;

/** Usage belongs to the current turn. A new user message or assistant reply without
 * delivery evidence must clear the previous turn's names. */
function findLatestAgentPluginUsage(messages: readonly ChatMessage[]): Usage | undefined {
  const current = messages.at(-1);
  if (current?.role !== 'assistant') return undefined;
  const event = current.events?.findLast(event => event.kind === 'ext' && event.name === 'agent_plugins');
  return event?.kind === 'ext' ? event.data as Usage : undefined;
}

/** What the strip shows for this chat: the latest usage's plugins minus the ones the human
 * excluded — or `null` when the latest usage belongs to another chat or nothing is left. */
function resolveAgentPluginStrip(
  { messages }: { messages: readonly ChatMessage[] },
  { conversationId }: { conversationId?: string | null | undefined },
): { id: string; state: AgentPluginChatState; plugins: Usage['plugins'] } | null {
  const latest = findLatestAgentPluginUsage(messages);
  const id = conversationId ?? latest?.conversationId;
  if (!id || !latest || latest.conversationId !== id) return null;
  const state = readAgentPluginChatState({ conversationId: id });
  const plugins = latest.plugins.filter(plugin => !state.excluded.includes(plugin.id));
  if (!plugins.length) return null;
  return { id, state, plugins };
}

/** A producer that only knows the id repeats it as the name; show that as words. */
function pluginLabel({ id, name }: Usage['plugins'][number]): string {
  return name && name !== id ? name : humanizeToolName({ name: id.replaceAll('-', ' ') });
}

/** One per-chat usage strip; removing a name persists its exclusion for future turns. */
export function AgentPluginUsage({ conversationId, messages, useTHook = useT }: { conversationId?: string | null; messages: readonly ChatMessage[] } & { useTHook?: typeof useT }) {
  const t = useTHook();
  const [, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener(AGENT_PLUGIN_STATE_CHANGED, refresh);
    window.addEventListener('storage', refresh);
    return () => { window.removeEventListener(AGENT_PLUGIN_STATE_CHANGED, refresh); window.removeEventListener('storage', refresh); };
  }, []);
  const strip = resolveAgentPluginStrip({ messages }, { conversationId });
  if (!strip) return null;
  const { id, state, plugins } = strip;
  return <div role="status" className="jini-chat-plugin-usage">
    <span>{t('Using:')}</span>
    {plugins.map(plugin => <span key={plugin.id} className="jini-chat-plugin-usage__chip">
      {pluginLabel(plugin)}<button type="button" aria-label={`${t('Stop using')} ${pluginLabel(plugin)}`} title={t('Stops future use in this chat. Guidance already loaded stays in the current context.')}
        onClick={() => writeAgentPluginChatState({ conversationId: id, state: { ...state, excluded: [...state.excluded, plugin.id] } })}>×</button>
    </span>)}
  </div>;
}
