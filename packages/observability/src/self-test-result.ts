/** @file What a self-test of error saving answers. */

/** `not_checked`: there was nothing to check it on. No row could be read back, or the row holds no message text. */
export type ObservabilitySelfTestCheck = 'pass' | 'fail' | 'not_checked';

export interface ObservabilitySelfTestResult {
  /** The id the made-up error was saved under. */
  readonly errorId: string;
  /** The error reached the store. `not_checked` when no row came back, so nothing shows that it did. */
  readonly saved: ObservabilitySelfTestCheck;
  /** It was found again by its id. */
  readonly readBack: ObservabilitySelfTestCheck;
  /** The saved message does not hold the made-up secret. */
  readonly secretMasked: ObservabilitySelfTestCheck;
  /** The saved message does not hold the made-up email. */
  readonly emailMasked: ObservabilitySelfTestCheck;
}
