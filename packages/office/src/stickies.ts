declare const model: unique symbol;

/** Reserved for the Sticky model. */
export type Sticky = { readonly [model]: never };
