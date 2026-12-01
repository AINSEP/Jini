import type { AuthServiceDeps } from "@jini-ai/core/contracts/site/user-management-server";

import type { MfaScope, MfaStore } from "@jini-ai/core/contracts/site/user-management-server";
export type { MfaScope, MfaFactor, MfaPending, MfaStore } from "@jini-ai/core/contracts/site/user-management-server";
/** A library adapter implements protocol crypto; accepted step enables replay prevention. */
export interface TotpPort {
  generate(): string;
  uri(input: { secret: string; label: string; issuer: string }): string;
  verify(input: { secret: string; code: string; nowMs: number }): Promise<number | null>;
}
/** Sealing adapters MUST authenticate the supplied workspace/principal context as AAD. */
export interface MfaSecretPort {
  seal(input: MfaScope & { secret: string }): Promise<string>;
  open(input: MfaScope & { sealedSecret: string }): Promise<string>;
}
export interface OwnerMfaDeps {
  auth: AuthServiceDeps;
  store: MfaStore;
  totp: TotpPort;
  secrets: MfaSecretPort;
  seededOwnerPrincipalId: string;
}
