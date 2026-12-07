import { createElement, type ReactElement } from 'react';
import { SketchEditor as InjectedSketchEditor, type SketchEditorProps } from '../../sketch-editor/react/components/SketchEditor.js';
import { useSketchSaveWorkflow, type SketchSaveWorkflowController, type UseSketchSaveWorkflowParams } from '../../sketch-editor/react/hooks/useSketchSaveWorkflow.js';
import { defaultSketchEditorDependencies } from './engine.js';

/** The host can still override the stock adapter with its own engine. */
export function SketchEditor(props: SketchEditorProps): ReactElement {
  return createElement(InjectedSketchEditor, { ...props, dependencies: props.dependencies ?? defaultSketchEditorDependencies });
}

/**
 * Wires `useSketchSaveWorkflow` to the real (`@excalidraw/excalidraw`-backed)
 * engine from `dependencies.ts`. Production callers that don't need to swap
 * the engine (i.e. everyone except `SketchEditor`, which accepts its own
 * `dependencies` prop so hosts/tests can inject a fake) should call this
 * instead of threading `engine` themselves. The stock binding now lives in this adapter.
 */
export function useWiredSketchSaveWorkflow(
  params: Omit<UseSketchSaveWorkflowParams, 'engine'>,
): SketchSaveWorkflowController {
  return useSketchSaveWorkflow({ ...params, engine: defaultSketchEditorDependencies.engine });
}
