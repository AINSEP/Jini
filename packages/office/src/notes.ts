declare const model: unique symbol;

/** Reserved for the Note model. */
export type Note = { readonly [model]: never };
