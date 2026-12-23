/** @file What a self-test of error saving answers. */

/** `not_checked`: the saved row holds no message text, so there was nothing to prove masking on. */
export type ObservabilitySelfTestCheck = 'pass' | 'fail' | 'not_checked';

export interface ObservabilitySelfTestResult {
  /** The id the made-up error was saved under. */
  readonly errorId: string;
  /** The store admitted the error. */
  readonly saved: ObservabilitySelfTestCheck;
  /** It was found again by its id. */
  readonly readBack: ObservabilitySelfTestCheck;
  /** The saved message does not hold the made-up secret. Fails when the row could not be read. */
  readonly secretMasked: ObservabilitySelfTestCheck;
  /** The saved message does not hold the made-up email. Fails when the row could not be read. */
  readonly emailMasked: ObservabilitySelfTestCheck;
}
