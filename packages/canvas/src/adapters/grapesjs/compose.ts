import { createElement, forwardRef } from 'react';
import type { CanvasEmbedPlaceholderDescriptor } from '../../html-editor/canvas-embed-placeholders.js';
import type { CanvasStyling } from '../../html-editor/canvas-style.js';
import {
  InteractiveHtmlEditor as InjectedHtmlEditor,
  type InteractiveHtmlEditorHandle,
  type InteractiveHtmlEditorProps,
} from '../../html-editor/react/components/InteractiveHtmlEditor.js';
import {
  useInteractiveHtmlEditor as useInjectedHtmlEditor, type InteractiveEditorController, type InteractiveEditorOptions,
} from '../../html-editor/react/hooks/useInteractiveHtmlEditor.js';
import { grapesJsHtmlEditorDependencies } from './engine.js';

type InjectedHook = typeof useInjectedHtmlEditor;

/** Retains the original host hook contract at the stock adapter entry. */
export function useInteractiveHtmlEditor(
  html: string,
  onChange: (html: string) => void,
  isProtectedElement?: (el: Element) => boolean,
  canvasStyling: CanvasStyling = {},
  describeEmbedPlaceholder?: (el: Element) => CanvasEmbedPlaceholderDescriptor | undefined,
  options: InteractiveEditorOptions = {},
): InteractiveEditorController {
  return useInjectedHtmlEditor(
    { html, onChange, dependencies: grapesJsHtmlEditorDependencies },
    { ...options, isProtectedElement, canvasStyling, describeEmbedPlaceholder },
  );
}

function useStockEditorHook(
  hook: typeof useInteractiveHtmlEditor,
  { html, onChange }: Parameters<InjectedHook>[0],
  { isProtectedElement, canvasStyling, describeEmbedPlaceholder, ...options }: NonNullable<Parameters<InjectedHook>[1]> = {},
): InteractiveEditorController {
  return hook(html, onChange, isProtectedElement, canvasStyling, describeEmbedPlaceholder, options);
}

export const InteractiveHtmlEditor = forwardRef<
  InteractiveHtmlEditorHandle,
  InteractiveHtmlEditorProps & { useInteractiveHtmlEditorHook?: typeof useInteractiveHtmlEditor }
>(function InteractiveHtmlEditor({ useInteractiveHtmlEditorHook, ...props }, ref) {
  return createElement(InjectedHtmlEditor, {
    ...props, ref, dependencies: grapesJsHtmlEditorDependencies,
    ...(useInteractiveHtmlEditorHook ? { useInteractiveHtmlEditorHook: useStockEditorHook.bind(null, useInteractiveHtmlEditorHook) } : {}),
  });
});
