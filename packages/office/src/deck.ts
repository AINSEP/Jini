declare const model: unique symbol;

/** Reserved for the Deck model. */
export type Deck = { readonly [model]: never };
