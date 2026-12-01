/** Binds translation, transport and owned tool/extension registries for a chat tree. */
import type { ReactNode } from 'react';
import type { ChatTransport } from '../../core/index.js';
import type { I18nAdapter } from '../slots.js';
import { ToolRendererRegistryContext, ExtEventRendererRegistryContext, ChatTransportContext, I18nContext } from '../hooks/context.js';
import type { ToolRendererRegistry } from '../tool-renderer-registry.js';
import type { ExtEventRendererRegistry } from '../ext-event-renderer-registry.js';

export interface JiniChatProviderProps {
  transport: ChatTransport;
  i18n?: I18nAdapter;
  /** Optional owned state; omitted bindings inherit the nearest provider or global default. */
  toolRendererRegistry?: ToolRendererRegistry;
  extEventRendererRegistry?: ExtEventRendererRegistry;
  children: ReactNode;
}

export function JiniChatProvider({ transport, i18n, toolRendererRegistry, extEventRendererRegistry, children }: JiniChatProviderProps) {
  let tree = <ChatTransportContext.Provider value={transport}>{children}</ChatTransportContext.Provider>;
  if (toolRendererRegistry) tree = <ToolRendererRegistryContext.Provider value={toolRendererRegistry}>{tree}</ToolRendererRegistryContext.Provider>;
  if (extEventRendererRegistry) tree = <ExtEventRendererRegistryContext.Provider value={extEventRendererRegistry}>{tree}</ExtEventRendererRegistryContext.Provider>;
  if (i18n) tree = <I18nContext.Provider value={i18n}>{tree}</I18nContext.Provider>;
  return tree;
}
