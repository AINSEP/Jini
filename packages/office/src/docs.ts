declare const model: unique symbol;

/** Reserved for the Doc model. */
export type Doc = { readonly [model]: never };
