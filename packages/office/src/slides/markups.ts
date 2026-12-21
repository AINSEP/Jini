import type { DatabaseSync } from 'node:sqlite';
import type { deckCapture, deckMarkupSave } from '../slides.js';
import type { z } from 'zod';
import type { SlideMarkups } from './slide-markups.js';

export function openSlideMarkups(db: DatabaseSync): SlideMarkups {
  db.exec(`CREATE TABLE IF NOT EXISTS office_slide_review_markups (
    deck_id TEXT NOT NULL, slide_id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL, note TEXT NOT NULL,
    PRIMARY KEY(deck_id, slide_id)
  ) STRICT`);
  const write = db.prepare('INSERT OR REPLACE INTO office_slide_review_markups (deck_id, slide_id, revision, data, note) VALUES (?, ?, ?, ?, ?)');
  const read = db.prepare('SELECT revision, data, note FROM office_slide_review_markups WHERE deck_id = ? AND slide_id = ?');
  return {
    save: ({ id, slideId, revision, dataUrl, note }: z.infer<typeof deckMarkupSave>) => { write.run(id, slideId, revision, dataUrl, note); },
    get: ({ id, slideId }: z.infer<typeof deckCapture>) => read.get(id, slideId) as { revision: number; data: string; note: string } | undefined,
  };
}
