/**
 * @file Custom-credential category vocabulary. Types only; this module owns the declaration a host's
 * custom-credential category list used to declare. The host imports it from here and keeps its
 * runtime category list.
 */

/** Shared saved-credential categories, readable without decrypting a row. Admin filter aliases
 * and host validation use this vocabulary; the ordered runtime list stays below. */
export type CustomCredentialCategoryId = "source-control" | "hosting" | "media" | "ai" | "ops" | "general";

export const CUSTOM_CREDENTIAL_CATEGORIES: readonly CustomCredentialCategoryId[] = ["source-control", "hosting", "media", "ai", "ops", "general"] satisfies readonly CustomCredentialCategoryId[];
