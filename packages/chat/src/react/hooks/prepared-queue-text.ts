// The pane's restored-input guard owns the current text. Keep this marker internal so
// historical input and direct conversation sends still go through their normal guard.
export const preparedQueueText = Symbol('preparedQueueText');
