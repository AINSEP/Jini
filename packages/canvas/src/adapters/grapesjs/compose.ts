import { createElement, forwardRef } from 'react';
import {
  InteractiveHtmlEditor as InjectedHtmlEditor,
  type InteractiveHtmlEditorHandle,
  type InteractiveHtmlEditorProps,
} from '../../html-editor/react/components/InteractiveHtmlEditor.js';
import {
  useInteractiveHtmlEditor as useInjectedHtmlEditor, type InteractiveEditorController, type InteractiveEditorInput,
} from '../../html-editor/react/hooks/useInteractiveHtmlEditor.js';
import { grapesJsHtmlEditorDependencies } from './engine.js';

/** Retains the original host hook contract at the stock adapter entry.
 * The positional arguments are now the injected hook's input and options objects. */
export function useInteractiveHtmlEditor(
  input: Omit<InteractiveEditorInput, 'dependencies'>,
  options: NonNullable<Parameters<typeof useInjectedHtmlEditor>[1]> = {},
): InteractiveEditorController {
  return useInjectedHtmlEditor({ ...input, dependencies: grapesJsHtmlEditorDependencies }, options);
}

export const InteractiveHtmlEditor = forwardRef<
  InteractiveHtmlEditorHandle,
  InteractiveHtmlEditorProps & { useInteractiveHtmlEditorHook?: typeof useInteractiveHtmlEditor }
>(function InteractiveHtmlEditor({ useInteractiveHtmlEditorHook = useInteractiveHtmlEditor, ...props }, ref) {
  return createElement(InjectedHtmlEditor, {
    ...props, ref, dependencies: grapesJsHtmlEditorDependencies, useInteractiveHtmlEditorHook,
  });
});
