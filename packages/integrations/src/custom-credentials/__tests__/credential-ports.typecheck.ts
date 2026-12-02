/** Core credential contracts must match the implementation in both directions. */
import type { CredentialAuthFailureDiagnostic, CredentialProbeInput, CredentialProbeStatus, CredentialVerification, CredentialedRequestPort, CredentialedRequestResult } from '@jini-ai/core/contracts/credentials';
import type { AuthFailureDiagnostic, CredentialConnectionProbeInput, CredentialConnectionProbeStatus, CredentialedRequestExecutedResult, CustomCredentialVerificationResult } from '../../credentialed-http/index.js';
import type { bindCredentialedRequestPort } from '../credential-ports.js';
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type CredentialPortTypePins = [
  Assert<Same<CredentialedRequestResult, CredentialedRequestExecutedResult>>,
  Assert<Same<CredentialVerification, CustomCredentialVerificationResult>>,
  Assert<Same<CredentialAuthFailureDiagnostic, AuthFailureDiagnostic>>,
  Assert<Same<CredentialProbeStatus, CredentialConnectionProbeStatus>>,
  Assert<Same<CredentialProbeInput, CredentialConnectionProbeInput>>,
  Assert<Same<ReturnType<typeof bindCredentialedRequestPort>, CredentialedRequestPort>>,
];
