/** The longest delay a timer holds. A longer one overflows and fires at once. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Whether `ms` is a limit to set a timer for. A non-finite value, or one past the timer maximum, sets none. */
export function hasTimerLimit(ms: number): boolean {
  // A timer reads Infinity or NaN as no delay at all.
  return Number.isFinite(ms) && ms <= MAX_TIMER_DELAY_MS;
}
