/**
 * @file The symbol under which `@jini-ai/daemon` hangs a refusal explanation on a tool descriptor.
 * It is enumerable so a spread copy keeps it; it is runtime wiring, never descriptor data.
 */
export const DENIAL_EXPLANATION = Symbol.for('jini.denialExplanation');
