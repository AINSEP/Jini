/** Error contract shared by placeholder adapters until native recognition is available. */
export interface UnsupportedVoicePlatformError extends Error {
  readonly code: "unsupported-on-platform";
  readonly platform: "windows" | "ios" | "android";
}
