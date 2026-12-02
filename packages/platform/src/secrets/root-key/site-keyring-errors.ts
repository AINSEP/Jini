import type { RootKeyRejection } from '../keyring.env.js';
import type { SiteKeySource } from './material.js';

export function createSiteKeyringErrors(required: {
  UnusableSiteKeyError: abstract new (...args: never[]) => Error & { source: 'env' | 'file'; reason: RootKeyRejection };
  describeSource(source: SiteKeySource): string;
  copy: {
    envVarName: string;
    rejectionDetail: Record<RootKeyRejection, (required: { hexDigits: number }) => string>;
    refusal(required: { subject: string; detail: string }, optional?: Record<string, never>): string;
    /** Host policy returns the complete suffix, including spacing, or an empty string.
     * Receives provenance and rejection only, never rejected key material. */
    recoveryWarning(required: { source: SiteKeySource; reason: RootKeyRejection }, optional?: Record<string, never>): string;
    alreadyExists(required: { keyFilePath: string }, optional?: Record<string, never>): string;
    rootRefusal: string; siteRefusal: string;
  };
}, _optional = {}) {
  class UnusableSiteKeyError extends Error {
    readonly source: 'env' | 'file';
    readonly reason: RootKeyRejection;
    constructor(input: { source: 'env' | 'file'; reason: RootKeyRejection; message: string }) {
      super(input.message);
      this.name = 'UnusableSiteKeyError'; this.source = input.source; this.reason = input.reason;
    }
  }
  class SiteKeyFileAlreadyExistsError extends Error {
    constructor(input: { keyFilePath: string }) {
      super(required.copy.alreadyExists(input)); this.name = 'SiteKeyFileAlreadyExistsError';
    }
  }
  return {
    UnusableSiteKeyError, SiteKeyFileAlreadyExistsError,
    unusableSiteKeyError: ({ source, rejection }: { source: SiteKeySource; rejection: { reason: RootKeyRejection; hexDigits: number } }, _optional = {}) => {
      const isEnv = source.kind === 'env';
      const subject = isEnv ? required.copy.envVarName : required.describeSource(source);
      const detail = required.copy.rejectionDetail[rejection.reason]({ hexDigits: rejection.hexDigits });
      const recoveryWarning = required.copy.recoveryWarning({ source, reason: rejection.reason });
      const refusal = required.copy.refusal({ subject, detail });
      return new UnusableSiteKeyError({ source: isEnv ? 'env' : 'file', reason: rejection.reason,
        message: refusal + recoveryWarning,
      });
    },
    rethrowKeyringError: ({ error }: { error: unknown }): never => {
      if (error instanceof required.UnusableSiteKeyError) throw new UnusableSiteKeyError({ source: error.source, reason: error.reason, message: error.message.replace(required.copy.rootRefusal, () => required.copy.siteRefusal) });
      throw error;
    },
  };
}
