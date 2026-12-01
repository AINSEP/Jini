import { createContext, useContext } from 'react';
import type { I18nAdapter } from '../slots.js';
import type { ChatTransport } from '../../core/index.js';
import { defaultToolRendererRegistry, type ToolRendererRegistry } from '../tool-renderer-registry.js';
import { defaultExtEventRendererRegistry, type ExtEventRendererRegistry } from '../ext-event-renderer-registry.js';

const PASSTHROUGH_I18N: I18nAdapter = {
  t: (key, vars) => interpolate(key, vars),
  locale: 'en',
};

function interpolate(template: string, vars: Record<string, string | number> | undefined): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = vars[name];
    return value === undefined ? `{${name}}` : String(value);
  });
}

export const I18nContext = createContext<I18nAdapter>(PASSTHROUGH_I18N);
export const ChatTransportContext = createContext<ChatTransport | undefined>(undefined);
export const ToolRendererRegistryContext = createContext<ToolRendererRegistry>(defaultToolRendererRegistry);
export const ExtEventRendererRegistryContext = createContext<ExtEventRendererRegistry>(defaultExtEventRendererRegistry);

/** Convenience for call sites that only need the translator function. */
export function useT(): I18nAdapter['t'] {
  return useContext(I18nContext).t;
}

export function useI18n(): I18nAdapter {
  return useContext(I18nContext);
}

/** Throws when read outside `<JiniChatProvider>` — unlike the other contexts, hooks that need a transport (`useConversation`/`useRunStream`) have no sensible no-op fallback. */
export function useChatTransport(): ChatTransport {
  const transport = useContext(ChatTransportContext);
  if (!transport) throw new Error('useChatTransport() must be called within <JiniChatProvider transport={...}>');
  return transport;
}

/** Read the nearest tool binding, or the compatibility default outside an owned provider. */
export function useToolRendererRegistry(): ToolRendererRegistry { return useContext(ToolRendererRegistryContext); }
/** Renderer lookup and grouping must read the same provider binding. */
export function useExtEventRendererRegistry(): ExtEventRendererRegistry { return useContext(ExtEventRendererRegistryContext); }
