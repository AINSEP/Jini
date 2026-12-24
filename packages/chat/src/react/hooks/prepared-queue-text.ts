/** Marks a send whose text the pane's restored-input guard already prepared. It is exported only so a
 * host's own conversation controller can honor it: historical input and direct conversation sends must
 * leave it out, so they still go through their normal guard. */
export const preparedQueueText = Symbol('preparedQueueText');
