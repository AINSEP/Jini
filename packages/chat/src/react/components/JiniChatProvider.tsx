import { ScreenSettings, type ReplyScreens } from './ReplyScreen.js';
import type { ChatObserver } from '@jini-ai/core/contracts/site/chat-core';
/**
 * @module JiniChatProvider
 *
 * Wires transport, project, analytics, i18n, and the artifact/tool/extension renderer
 * registries into context — exactly the `JiniChatProviderProps` shape from
 * `ADS-memory/reports/jini-port/recon/r4b-webui-design.md` §2. This is the ONE file in
 * this package's presentational layer allowed to bind concrete
 * adapters/slots to context (mirrors the OD slice discipline's
 * "only `dependencies.ts` binds a provider" rule, per §5's engine-core
 * boundary lint item 3 — the composition-root analogue for a package
 * instead of a feature slice).
 *
 * `slots`/`onFeedback` are threaded through unchanged for a
 * consuming host to read via `useJiniChatSlots()`/`useOnFeedback()` — this
 * package's own components (`<Composer>`, `<MessageRow>`, ...) take the
 * slots they need directly as props rather than reading them from context
 * implicitly, so a host retains full control over composition; the context
 * value exists for a host's OWN wrapper components to reach the same slots
 * without re-threading props through every layer.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { ChatTransport, OnFeedback } from '../../core/index.js';
import type { AnalyticsAdapter, AttachmentTraySlot, ComposerSlots, FilePreviewSlot, I18nAdapter, ModelAgentPickerSlot, AnnotationAdapter, ProjectContextValue } from '../slots.js';
import { useChatI18n } from './bundled-chat-i18n.js';
import type { RendererRegistry } from '../artifact-types.js';
import { ChatObserverContext, AnalyticsContext, ArtifactRegistryContext, ToolRendererRegistryContext, ExtEventRendererRegistryContext, ChatTransportContext, I18nContext, ProjectContext } from '../hooks/context.js';

import type { ToolRendererRegistry } from '../tool-renderer-registry.js';
import type { ExtEventRendererRegistry } from '../ext-event-renderer-registry.js';

export interface JiniChatSlots {
  modelPicker?: ModelAgentPickerSlot;
  composer?: ComposerSlots;
  filePreview?: FilePreviewSlot;
  annotation?: AnnotationAdapter;
  attachmentTray?: AttachmentTraySlot;
}

export interface JiniChatProviderProps {
  transport: ChatTransport;
  screens?: ReplyScreens;
  observer?: ChatObserver;
  project?: ProjectContextValue;
  analytics?: AnalyticsAdapter;
  i18n?: I18nAdapter;
  /** Selects a bundled dictionary when an explicit adapter is omitted. It loads on demand, with English available meanwhile. */
  locale?: string;
  artifactRegistry?: RendererRegistry;
  /** Optional owned state; omitted bindings inherit the nearest provider or global default. */
  toolRendererRegistry?: ToolRendererRegistry;
  extEventRendererRegistry?: ExtEventRendererRegistry;
  slots?: JiniChatSlots;
  onFeedback?: OnFeedback;
  children: ReactNode;
}

const JiniChatSlotsContext = createContext<JiniChatSlots>({});
const OnFeedbackContext = createContext<OnFeedback | undefined>(undefined);

function ChatI18nBoundary({ i18n, locale, children, useChatI18nHook = useChatI18n }: {
  i18n: I18nAdapter | undefined;
  locale: string | undefined;
  children: ReactNode;
  useChatI18nHook?: typeof useChatI18n;
}) {
  // Loads the selected bundled dictionary when no adapter is supplied, with English available during loading.
  const adapter = useChatI18nHook(i18n, locale);
  return adapter ? <I18nContext.Provider value={adapter}>{children}</I18nContext.Provider> : children;
}

export function JiniChatProvider({ screens, transport, observer, project, analytics, i18n, locale, artifactRegistry, toolRendererRegistry, extEventRendererRegistry, slots, onFeedback, children }: JiniChatProviderProps) {
  let tree = (
    <ChatTransportContext.Provider value={transport}>
      <JiniChatSlotsContext.Provider value={slots ?? {}}>
        <OnFeedbackContext.Provider value={onFeedback}>{children}</OnFeedbackContext.Provider>
      </JiniChatSlotsContext.Provider>
    </ChatTransportContext.Provider>
  );
  const inherited = useContext(ScreenSettings);
  tree = <ScreenSettings.Provider value={screens ?? inherited}>{tree}</ScreenSettings.Provider>;
  if (observer) tree = <ChatObserverContext.Provider value={observer}>{tree}</ChatObserverContext.Provider>;
  if (toolRendererRegistry) tree = <ToolRendererRegistryContext.Provider value={toolRendererRegistry}>{tree}</ToolRendererRegistryContext.Provider>;
  if (extEventRendererRegistry) tree = <ExtEventRendererRegistryContext.Provider value={extEventRendererRegistry}>{tree}</ExtEventRendererRegistryContext.Provider>;
  if (artifactRegistry) tree = <ArtifactRegistryContext.Provider value={artifactRegistry}>{tree}</ArtifactRegistryContext.Provider>;
  if (project) tree = <ProjectContext.Provider value={project}>{tree}</ProjectContext.Provider>;
  if (analytics) tree = <AnalyticsContext.Provider value={analytics}>{tree}</AnalyticsContext.Provider>;
  return <ChatI18nBoundary i18n={i18n} locale={locale}>{tree}</ChatI18nBoundary>;
}

export function useJiniChatSlots(): JiniChatSlots {
  return useContext(JiniChatSlotsContext);
}

export function useOnFeedback(): OnFeedback | undefined {
  return useContext(OnFeedbackContext);
}
