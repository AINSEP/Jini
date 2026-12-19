export const RECOVERY_LIMIT = 3;
export const RECOVERY_WINDOW_MS = 5 * 60_000;
export const RUN_STALENESS_MS = 30 * 60_000;
export const SAVED_WORK_NOTICE = "The assistant stopped after making no progress. Saved work is above.";
export const AWAITING_ANSWER_NOTICE = "The assistant stopped while waiting for your answer. Saved work is above.";
// Keep this specific so host failure renderers retain the terminal diagnostic.
export const EXHAUSTED_NOTICE = "The assistant could not continue within its recovery limits. Saved work is above.";
