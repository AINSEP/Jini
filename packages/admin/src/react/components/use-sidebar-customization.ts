import { ToolInputError } from '@jini-ai/core';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { useSerialWrites } from '@jini-ai/ui/panel-kit';
import type { SortableLayout } from '@jini-ai/ui/sortable';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { registerSidebarCommands, type SidebarAgentOptions } from './sidebar-commands.js';
import {
  changeSidebarPreferences, defaultSidebarPreferences, normalizeSidebarPreferences, SIDEBAR_LOAD_NOTICE, SIDEBAR_SAVE_NOTICE,
  type SidebarAction, type SidebarPreferences, type SidebarPreferencesPort,
} from './sidebar-preferences.js';

interface Session {
  active: boolean;
  ready: boolean;
  prefs: SidebarPreferences;
}

interface View {
  readonly session: Session;
  readonly prefs: SidebarPreferences;
  readonly ready: boolean;
  readonly notice: string | null;
}

function viewOf(session: Session, notice: string | null = null): View {
  return { session, prefs: session.prefs, ready: session.ready, notice };
}

function startLoad({ port, session, publish }: {
  port: SidebarPreferencesPort; session: Session; publish: (view: View) => void;
}): () => void {
  let current = true;
  session.active = true;
  const read = orFallback({
    work: async () => normalizeSidebarPreferences({ prefs: await port.load() }),
    fallback: null, step: 'Load sidebar preferences',
  });
  void read.then((prefs) => {
    if (!current) return;
    session.prefs = prefs ?? defaultSidebarPreferences();
    session.ready = prefs !== null;
    publish(viewOf(session, prefs === null ? SIDEBAR_LOAD_NOTICE : null));
  });
  return () => { current = false; session.active = false; session.ready = false; };
}

export interface SidebarCustomizationState {
  readonly prefs: SidebarPreferences;
  readonly ready: boolean;
  readonly notice: string | null;
  readonly apply: (action: SidebarAction) => Promise<boolean>;
}

export function useSidebarCustomization({ port, agent, defaults }: {
  port: SidebarPreferencesPort; agent: SidebarAgentOptions | undefined; defaults: SortableLayout;
}, { useSerialWritesHook = useSerialWrites } = {}): SidebarCustomizationState {
  const session = useMemo<Session>(() => ({ active: false, ready: false, prefs: defaultSidebarPreferences() }), [port]);
  const [shown, setShown] = useState(() => viewOf(session));
  const writes = useSerialWritesHook();
  useEffect(() => startLoad({ port, session, publish: setShown }), [port, session]);

  const apply = useCallback(async (action: SidebarAction): Promise<boolean> => {
    if (!session.ready) throw new ToolInputError({ message: 'Sidebar preferences are not available to change.' });
    // Read the latest snapshot synchronously so two commands in the same render both take effect.
    const prefs = changeSidebarPreferences({ prefs: session.prefs, defaults, action });
    session.prefs = prefs;
    setShown(viewOf(session));
    const saved = await orFallback({
      work: () => writes.run({ task: async () => { await port.save(prefs); return true; } }),
      fallback: false, step: 'Save sidebar preferences',
    });
    if (session.active && session.prefs === prefs) setShown(viewOf(session, saved ? null : SIDEBAR_SAVE_NOTICE));
    return saved;
  }, [port, session, defaults, writes]);

  const view = shown.session === session ? shown : viewOf(session);
  const agentEnabled = agent?.isEnabled();
  useEffect(() => {
    if (!view.ready || !agent || !agentEnabled) return;
    return registerSidebarCommands({ agent, apply });
  }, [agent, agentEnabled, apply, view.ready]);
  return { prefs: view.prefs, ready: view.ready, notice: view.notice, apply };
}
