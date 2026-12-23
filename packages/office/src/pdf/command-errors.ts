import { translateKey, type Translate } from '@jini-ai/core/text';

export type CommandRefusalCode = 'INPUT' | 'UNAVAILABLE' | 'HUMAN_REQUIRED' | 'BUSY' | 'CHANGED';

export class CommandRefusal extends Error {
  constructor(readonly code: CommandRefusalCode, readonly reason: string = 'A signer response is required.', options?: ErrorOptions) {
    super(`[${code}] ${reason}`, options);
  }
}

export class StaleInverseError extends CommandRefusal {
  constructor() {
    super('CHANGED', 'The signing draft changed after the edit. Reload it and try again.');
  }
}


const approvalErrors = {
  cancelled: { code: 'APPROVAL_CANCELLED', message: 'Command approval was cancelled.' },
  declined: { code: 'APPROVAL_DECLINED', message: 'Command approval was declined.' },
  expired: { code: 'APPROVAL_EXPIRED', message: 'Command approval expired.' },
} as const;

export class CommandApprovalError extends Error {
  readonly code: typeof approvalErrors[keyof typeof approvalErrors]['code'];

  constructor(readonly status: keyof typeof approvalErrors, { unspecifiedReason, translate = translateKey }: { unspecifiedReason?: boolean; translate?: Translate | undefined } = {}) {
    const { code, message } = approvalErrors[status];
    super(translate(unspecifiedReason ? 'Command approval was declined or expired.' : message));
    this.code = code;
  }
}
