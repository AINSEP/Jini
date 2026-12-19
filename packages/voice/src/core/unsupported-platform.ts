/** Thrown by placeholder platform adapters until native recognition is available. */
export class UnsupportedVoicePlatformError extends Error {
  readonly code = "unsupported-on-platform";

  constructor(readonly platform: "windows" | "ios" | "android") {
    super(`Voice transcription is unsupported on this platform (${platform}).`);
    this.name = "UnsupportedVoicePlatformError";
  }
}
