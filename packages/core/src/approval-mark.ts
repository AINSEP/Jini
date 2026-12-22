import { createConsoleLogger } from './primitives/logger.js';
import type { ToolRegistration } from './tool-registry.js';

/** Set by `applyApprovalPolicy`. Enumerable, so it survives a host spreading the registration to wrap it further. */
const APPROVAL_POLICY_APPLIED = Symbol.for('jini.approvalPolicyApplied');

export function markApprovalPolicyApplied({ registration }: { readonly registration: ToolRegistration }): ToolRegistration {
  const marked = { ...registration, [APPROVAL_POLICY_APPLIED]: true };
  return marked;
}

const logger = createConsoleLogger({ prefix: '' });

/** A `'policy'` tool nobody wrapped runs with no card and no error, so say so when it is registered. A warning only. */
export function warnIfApprovalPolicyMissing({ registration }: { readonly registration: ToolRegistration }): void {
  const { descriptor } = registration;
  const approval = descriptor.metadata?.approval;
  if (approval?.confirmation !== 'policy' || approval.class === 'read' || descriptor.requiresConfirmation) return;
  if (APPROVAL_POLICY_APPLIED in registration) return;
  logger.warn({ message: `[@jini-ai/core] tool "${descriptor.id}" (${approval.class}) declares approval confirmation 'policy' but was registered without applyApprovalPolicy. It will run with no approval card unless the host gates it another way.` });
}
