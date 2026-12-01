/** Member-login preset and identity types: what a login-provider contribution declares and what a verified login yields. */
export type { LoginProvider, LoginProviderPreset } from "@jini-ai/core/contracts/site/user-management-server";

/** Only completeOidcLogin creates this result after cryptographic verification. No raw tokens. */
export interface VerifiedLoginIdentity {
  readonly providerId: string;
  readonly issuer: string;
  readonly subject: string;
  readonly email: string;
  readonly emailAuthoritative: boolean;
}

export type MemberLoginOutcomeCode = "LOGIN_UNAVAILABLE" | "LOGIN_INVALID" | "LOGIN_BLOCKED" | "LOGIN_CONFLICT";

/** Fixed codes are safe for routes/logging; upstream OAuth exceptions can contain sensitive data. */
export class MemberLoginError extends Error {
  readonly code: MemberLoginOutcomeCode;
  constructor(required: { code: MemberLoginOutcomeCode }, _options: Record<string, never> = {}) {
    super(required.code);
    this.code = required.code;
    this.name = "MemberLoginError";
  }
}
