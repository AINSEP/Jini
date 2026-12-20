export const deckChannels = { request: 'office:slides:request', changed: 'office:slides:changed' } as const;
export const chatDeckComponentId = 'OfficeSlideDeck';

export type SlideIds = { request?: string; changed?: string; component?: string };

export function resolveSlideIds(options: SlideIds = {}) {
  return {
    request: options.request ?? deckChannels.request,
    changed: options.changed ?? deckChannels.changed,
    component: options.component ?? chatDeckComponentId,
  };
}
