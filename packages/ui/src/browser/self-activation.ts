/**
 * Whether a keydown that reached the card should open the project.
 *
 * The `event.target !== event.currentTarget` half is the whole reason this is a function rather
 * than an inline condition. The card is a keyboard-activated open target, and it is also the
 * ANCESTOR of the delete button; a keydown on that button bubbles to the card, where an unguarded
 * handler called `preventDefault()` — cancelling the very click the browser was about to synthesize
 * from the key — and then opened the project. Keyboard users therefore could not reach the delete
 * confirmation at all: Enter or Space on a focused delete button opened the project instead.
 *
 * An overlay can stop both keydown and click propagation, while a descendant button may stop
 * only clicks. Guarding at the card instead of at each descendant covers both shapes and any
 * control added later, which is why the check lives here and not on the button.
 *
 * @param event the keydown, narrowed to the three fields this decision reads — so a test can call
 *   it with plain objects and no DOM.
 * @complexity O(1) time, O(1) space.
 */
export function isCardOpenKey(event: {
  key: string;
  target: EventTarget | null;
  currentTarget: EventTarget | null;
}): boolean {
  if (event.target !== event.currentTarget) return false;
  return event.key === 'Enter' || event.key === ' ';
}

