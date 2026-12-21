import { OfficeError } from '../core/errors.js';
import { allocateRecordSlug } from './record-slug.js';
import type { DeckRecord, DeckPersistence } from './store.js';

/** In-memory implementation of the same draft/history CAS used by the legacy SQL adapter. */
export function createMemoryDeckPersistence(): DeckPersistence {
  const records = new Map<string, DeckRecord>();
  const aliases = new Map<string, string>();
  const slugFor = (id: string, title: string) =>
    allocateRecordSlug(title, 'deck', (candidate) => aliases.has(candidate) && aliases.get(candidate) !== id);
  return {
    read: ({ id }) => {
      const record = records.get(id) ?? records.get(aliases.get(id) ?? id);
      return record && structuredClone(record);
    },
    list: () => Array.from(records.values(), ({ id, slug, revision, draft }) => ({
      id: id!, ...(slug && { slug }), revision, title: draft.title, theme: draft.theme, slideCount: draft.slides.length,
    })).reverse(),
    insert: (id, draft) => {
      if (records.has(id)) throw new OfficeError('already-exists', 'A slide deck with this identifier already exists.');
      const slug = slugFor(id, draft.title);
      records.set(id, { id, slug, draft: structuredClone(draft), history: [], revision: 1 });
      aliases.set(slug, id);
    },
    delete: ({ id, revision }) => {
      // A stale delete leaves both the record and its saved addresses intact.
      if (records.get(id)?.revision !== revision) return false;
      records.delete(id);
      for (const [alias, owner] of aliases) {
        // Only release addresses belonging to the deleted deck.
        if (owner === id) aliases.delete(alias);
      }
      return true;
    },
    update: ({ id, revision }, draft, history) => {
      const before = records.get(id);
      // A stale edit must leave both the draft and the undo stack intact.
      if (!before || before.revision !== revision) return false;
      const slug = before.draft.title === draft.title ? before.slug! : slugFor(id, draft.title);
      records.set(id, { id, slug, draft: structuredClone(draft), history: structuredClone(history), revision: revision + 1 });
      aliases.set(slug, id);
      return true;
    },
  };
}
