import { ToolInputError } from '@jini-ai/core';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { registerSidebarCommands, type SidebarAgentOptions } from './sidebar-commands.js';
import type { SidebarCustomizationKit, SidebarOrderModel, SortableLayout } from './sidebar-customization-kit.js';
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

function startLoad({ port, session, publish, model }: {
  port: SidebarPreferencesPort; session: Session; publish: (view: View) => void; model: SidebarOrderModel;
}): () => void {
  let current = true;
  session.active = true;
  const read = orFallback({
    work: async () => normalizeSidebarPreferences({ prefs: await port.load(), model }),
    fallback: null, step: 'Load sidebar preferences',
  });
  void read.then((prefs) => {
    if (!current) return;
    session.prefs = prefs ?? defaultSidebarPreferences({ model });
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

export function useSidebarCustomization({ port, agent, defaults, model, useSerialWritesHook }: {
  port: SidebarPreferencesPort; agent: SidebarAgentOptions | undefined; defaults: SortableLayout; model: SidebarOrderModel;
  useSerialWritesHook: SidebarCustomizationKit['useSerialWrites'];
}): SidebarCustomizationState {
  const session = useMemo<Session>(() => ({ active: false, ready: false, prefs: defaultSidebarPreferences({ model }) }), [port, model]);
  const [shown, setShown] = useState(() => viewOf(session));
  const writes = useSerialWritesHook();
  useEffect(() => startLoad({ port, session, publish: setShown, model }), [port, session, model]);

  const apply = useCallback(async (action: SidebarAction): Promise<boolean> => {
    if (!session.ready) throw new ToolInputError({ message: 'Sidebar preferences are not available to change.' });
    // Read the latest snapshot synchronously so two commands in the same render both take effect.
    const prefs = changeSidebarPreferences({ prefs: session.prefs, defaults, action, model });
    session.prefs = prefs;
    setShown(viewOf(session));
    const saved = await orFallback({
      work: () => writes.run({ task: async () => { await port.save(prefs); return true; } }),
      fallback: false, step: 'Save sidebar preferences',
    });
    if (session.active && session.prefs === prefs) setShown(viewOf(session, saved ? null : SIDEBAR_SAVE_NOTICE));
    return saved;
  }, [port, session, defaults, model, writes]);

  const view = shown.session === session ? shown : viewOf(session);
  const agentEnabled = agent?.isEnabled();
  useEffect(() => {
    if (!view.ready || !agent || !agentEnabled) return;
    return registerSidebarCommands({ agent, apply });
  }, [agent, agentEnabled, apply, view.ready]);
  return { prefs: view.prefs, ready: view.ready, notice: view.notice, apply };
}
