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


export class CommandApprovalError extends Error {
  readonly code: 'APPROVAL_CANCELLED' | 'APPROVAL_DECLINED';

  constructor(readonly status: 'declined' | 'cancelled') {
    const cancelled = status === 'cancelled';
    super(cancelled ? 'Command approval was cancelled.' : 'Command approval was declined or expired.');
    this.code = cancelled ? 'APPROVAL_CANCELLED' : 'APPROVAL_DECLINED';
  }
}
