import type { deckCapture, deckMarkupSave } from '../slides.js';
import type { z } from 'zod';
export type SlideMarkups = {
  save(input: z.infer<typeof deckMarkupSave>): void;
  get(input: z.infer<typeof deckCapture>): { revision: number; data: string; note: string } | undefined;
};
