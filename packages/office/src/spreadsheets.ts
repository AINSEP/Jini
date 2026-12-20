declare const model: unique symbol;

/** Reserved for the Workbook model. */
export type Workbook = { readonly [model]: never };
