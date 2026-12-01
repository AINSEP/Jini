import { createTier2ImportSeam as create, type CreateTier2ImportSeamRequired } from '../../worker/import-seam.js';
import { pluginSdkBinding } from './fixture-bindings.js';
export function createTier2ImportSeam(required: Omit<CreateTier2ImportSeamRequired, 'pluginSdkBinding'>, _optional: Record<string, never> = {}) {
  const seam = create({ ...required, pluginSdkBinding });
  return async (entryPath: string, packageRoot = entryPath) => {
    const result = await seam({ plugin: { pluginId: required.manifest.id, packageRoot }, modulePath: entryPath });
    if (typeof result === 'string') throw new Error(result);
    return { default: result.exported };
  };
}
