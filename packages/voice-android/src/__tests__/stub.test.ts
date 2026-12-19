import { UnsupportedVoicePlatformError } from "@jini-ai/voice";
import { expect, it } from "vitest";
import { createAndroidTranscriptionPort } from "../index.js";

it("reports unavailable and rejects transcription with a typed Android error", async () => {
  const port = createAndroidTranscriptionPort();
  await expect(port.isAvailable()).resolves.toEqual({ available: false, reason: "unsupported-on-platform" });
  const error = await port.transcribe({ wavBuffer: new Uint8Array() }).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(UnsupportedVoicePlatformError);
  expect(error).toMatchObject({ code: "unsupported-on-platform", platform: "android" });
});
