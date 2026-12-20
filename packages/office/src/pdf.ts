declare const model: unique symbol;

/** Reserved for the Pdf model. */
export type Pdf = { readonly [model]: never };
