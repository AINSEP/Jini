/**
 * Whether the browser says a person caused this DOM event. Page drivers that fill fields and click
 * buttons from script dispatch untrusted events.
 */
export function isPersonEvent({ event }: { event: { isTrusted?: boolean } }, _options = {}): boolean {
  return event.isTrusted === true;
}
