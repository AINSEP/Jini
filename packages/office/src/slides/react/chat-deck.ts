import { z } from 'zod/v3';
import { chatDeckComponentId } from '../compatibility.js';

const propsSchema = z.object({ deckId: z.string().uuid(), title: z.string() });
export const chatDeckSpec = {
  id: chatDeckComponentId, provider: 'desktop', capabilities: ['slide decks'], propsSchema,
};
