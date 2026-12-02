/** Core source-control contracts and deploy compatibility cannot drift from their implementations. */
import type { SourceControlCommitFilesResult, SourceControlFileWritePlan, SourceControlFileWritePlanResult, SourceControlFileWriter } from '@jini-ai/core/contracts/credentials';
import type { PublishCompatibilityPort } from '@jini-ai/core/contracts/site/custom-credential-publish-compatibility';
import type { CommitFilesResult, FileWritePlan, FileWritePlanResult, SourceControlProvider } from '../site/provider-module.js';
import type { bindPublishCompatibility } from '../../deploy/site/publish-credentials/compatibility-port.js';
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type SourceControlPortTypePins = [
  Assert<Same<SourceControlFileWritePlan, FileWritePlan>>,
  Assert<Same<SourceControlFileWritePlanResult, FileWritePlanResult>>,
  Assert<Same<SourceControlCommitFilesResult, CommitFilesResult>>,
  // The host's built provider is usable as the port's writer without a wrapper (same object).
  Assert<SourceControlProvider extends SourceControlFileWriter ? true : false>,
  // Deployments binds the port without importing it; this holds the two shapes together.
  Assert<Same<ReturnType<typeof bindPublishCompatibility>, PublishCompatibilityPort>>,
];
