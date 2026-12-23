/** @file What a self-test of error saving answers. */

export type ObservabilitySelfTestCheck = 'pass' | 'fail';

export interface ObservabilitySelfTestResult {
  /** The id the made-up error was saved under. */
  readonly errorId: string;
  /** The store admitted the error. */
  readonly saved: ObservabilitySelfTestCheck;
  /** It was found again by its id. */
  readonly readBack: ObservabilitySelfTestCheck;
  /** The saved row does not hold the made-up secret. Fails when the row could not be read. */
  readonly secretMasked: ObservabilitySelfTestCheck;
  /** The saved row does not hold the made-up email. Fails when the row could not be read. */
  readonly emailMasked: ObservabilitySelfTestCheck;
}
