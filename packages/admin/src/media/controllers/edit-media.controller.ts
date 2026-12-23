import { createControllerStore, describeApiError } from '@jini-ai/core/admin-runtime';
import { isEditConflict } from "../../core/edit-conflict.js";
import { VERSION_CONFLICT_MESSAGE } from "../../shell/lib/version-conflict.js";
import type { MediaApiPort } from '../ports.js';
import type { MediaAsset, MediaMetadataPatch, UploadInput } from '../models.js';
import { diffMediaMetadata, canReplaceMedia } from '../rules.js';
function createMediaSavePerformer(
  store: ReturnType<typeof createControllerStore<{ draft: MediaMetadataPatch; saving: boolean; error: string | null }>>,
  accept: (saved: MediaAsset) => void,
) {
  return async function perform(run: () => Promise<MediaAsset>) {
    if (store.signal.aborted || store.getSnapshot().saving) return false;
    store.set({ patch: { saving: true, error: null } });
    try {
      const saved = await run();
      if (store.signal.aborted) return false;
      accept(saved);
      store.set({
        patch: {
          draft: metadataDraft({ item: saved }),
        },
      });
      return true;
    } catch (error) {
      store.set({
        patch: { error: isEditConflict(error) ? VERSION_CONFLICT_MESSAGE : describeApiError({ e: error, fallback: 'Failed to save media metadata' }) },
      });
    } finally {
      store.set({ patch: { saving: false } });
    }
    // Reached only through the catch above: the failure is already recorded in `error`.
    return false;
  }
}

export function createEditMediaController(
  { api, item }: { api: MediaApiPort; item: MediaAsset },
  _optional: Record<string, never> = {},
) {
  // Frozen at mount, exactly like draft's initializer — stays the value draft was seeded
  // from even as the live list advances underneath it. Never diff against a drifting item.
  let baseline = Object.freeze({ ...item });
  const store = createControllerStore({
    initial: {
      draft: metadataDraft({ item }),
      saving: false,
      error: null as string | null,
    },
  });
  const perform = createMediaSavePerformer(store, saved => { baseline = saved; });
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    dispose: store.dispose,
    setDraft({ patch }: { patch: MediaMetadataPatch }, _optional: Record<string, never> = {}) {
      if (!store.getSnapshot().saving)
        store.set({ patch: { draft: { ...store.getSnapshot().draft, ...patch } } });
    },
    async save(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
      const patch = diffMediaMetadata({ item: baseline, draft: store.getSnapshot().draft });
      if (Object.keys(patch).length === 0) return true;
      return perform(() => api.update({ id: item.id, patch: { ...patch, expectedVersion: baseline.version } }, { signal: store.signal }));
    },
    async replace({ upload }: { upload: UploadInput }, _optional: Record<string, never> = {}) {
      if (!canReplaceMedia({ api })) {
        store.set({ patch: { error: 'File replacement is unavailable' } });
        return false;
      }
      return perform(() => api.replace!({ id: item.id, upload }, { signal: store.signal }));
    },
  };
}

/** Do not invent CMS fields for hosts which omit them: undefined is an untouched field. */
function metadataDraft({ item }: { item: MediaAsset }): MediaMetadataPatch {
  return Object.fromEntries(Object.entries({ title: item.title, slug: item.slug, alt: item.alt,
    caption: item.caption, credit: item.credit, description: item.description, width: item.width, height: item.height,
    cssClass: item.cssClass, htmlAttributes: item.htmlAttributes }).filter(([, value]) => value !== undefined));
}
