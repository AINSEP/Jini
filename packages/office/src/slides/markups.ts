import type { deckCapture, deckMarkupSave } from '../slides.js';
import type { z } from 'zod';
import type { SlideMarkups } from './slide-markups.js';
import { ensureSchema, type SlidesSqlitePort } from './sqlite-schema.js';

export function openSlideMarkups(connection: SlidesSqlitePort | { port: SlidesSqlitePort; workspaceId: string }): SlideMarkups {
  const { port, workspaceId } = markupConnection(connection);
  const write = port.prepare(`INSERT INTO office_slide_review_markups (workspace_id, deck_id, slide_id, revision, data, note)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(deck_id, slide_id) DO UPDATE
    SET revision = excluded.revision, data = excluded.data, note = excluded.note
    WHERE workspace_id = excluded.workspace_id`);
  const read = port.prepare('SELECT revision, data, note FROM office_slide_review_markups WHERE workspace_id = ? AND deck_id = ? AND slide_id = ?');
  return {
    save: ({ id, slideId, revision, dataUrl, note }: z.infer<typeof deckMarkupSave>) => { write.run(workspaceId, id, slideId, revision, dataUrl, note); },
    get: ({ id, slideId }: z.infer<typeof deckCapture>) =>
      read.get(workspaceId, id, slideId) as { revision: number; data: string; note: string } | undefined,
  };
}

function markupConnection(connection: SlidesSqlitePort | { port: SlidesSqlitePort; workspaceId: string }) {
  // The old connection-only call still initializes the schema for the default workspace.
  if ('port' in connection) return connection;
  ensureSchema(connection);
  return { port: connection, workspaceId: 'default' };
}
