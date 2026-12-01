import type { CredentialAuthSchemeRule as CredentialSchemeRule } from "../credentials.js";
export type { CredentialSchemeRule };

export interface CredentialSchemeRegistry {
  readonly rules: readonly CredentialSchemeRule[];
  readonly refusals: readonly string[];
}
