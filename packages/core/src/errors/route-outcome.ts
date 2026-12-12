/** Only local producers can attach a receipt. JSON fields and reference text cannot attest to recording. */
export const routeOutcome = Symbol('jini.route-outcome');

/** A host can serialize a refusal into a fresh response. Only the original throw at its recorded status owns that incident. */
export const recordedRefusals = new WeakMap<Error, number>();
