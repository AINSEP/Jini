import type { CreateSurfaceMessage } from './agent-to-renderer.js';
import type { A2uiInterpreter } from './interpreter.js';

/** Persist this JSON in the host's existing transcript store and replay it normally on reload.
 * Pending RPCs are deliberately excluded: restoring a view must never repeat an action. */
export function snapshotSurface({ interpreter, surfaceId }: {
  interpreter: A2uiInterpreter; surfaceId: string;
}, _options = {}): CreateSurfaceMessage | undefined {
  const surface = interpreter.getSurface({ surfaceId });
  if (!surface) return undefined;
  const dataModel = surface.dataModel;
  if (!dataModel || typeof dataModel !== 'object' || Array.isArray(dataModel)) {
    throw new Error('Only object data models can be restored with createSurface');
  }
  const components = [...surface.components.values()].map(({ id, component, props }) => ({ ...props, id, component }));
  const message: CreateSurfaceMessage = { version: 'v1.0', createSurface: {
    surfaceId, catalogId: surface.catalogId, dataModel: dataModel as Record<string, unknown>,
    ...(components.length ? { components } : {}),
    ...(surface.surfaceProperties === undefined ? {} : { surfaceProperties: surface.surfaceProperties }),
    ...(surface.sendDataModel === undefined ? {} : { sendDataModel: surface.sendDataModel }),
  } };
  // Detach mutable host-owned data so a queued save captures exactly this revision.
  return JSON.parse(JSON.stringify(message)) as CreateSurfaceMessage;
}
