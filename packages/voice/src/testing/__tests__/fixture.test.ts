import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { TranscriptionPort } from "../../contracts/wav-transcription.js";
import { assertTranscriptionFixture } from "../index.js";

const fixture = {
  wavBuffer: new Uint8Array(readFileSync(new URL("../../../fixtures/tone.wav", import.meta.url))),
  expectedText: "test tone",
};

const fakeProvider: TranscriptionPort = {
  async isAvailable() { return { available: true }; },
  async transcribe({ wavBuffer }) {
    const digest = createHash("sha256").update(wavBuffer).digest("hex");
    return { text: digest === "f359ed3acc66a39b3408c14529df270be057b26fb7d8bfb89df7c60e17e8d526" ? "test tone" : "", elapsedMs: 2 };
  },
};

it("transcribes the committed WAV through the provider contract without a microphone", async () => {
  await expect(assertTranscriptionFixture(fakeProvider, fixture)).resolves.toEqual({ text: "test tone", elapsedMs: 2 });
});

it("fails conformance when the fixture bytes change", async () => {
  const wavBuffer = fixture.wavBuffer.slice();
  wavBuffer[44] = 255;
  await expect(assertTranscriptionFixture(fakeProvider, { ...fixture, wavBuffer }))
    .rejects.toThrow('Expected transcript "test tone", received ""');
});

it("fails before transcription when the provider is unavailable", async () => {
  const port: TranscriptionPort = {
    async isAvailable() { return { available: false, reason: "model missing" }; },
    async transcribe() { throw new Error("unavailable provider must not be called"); },
  };
  await expect(assertTranscriptionFixture(port, fixture))
    .rejects.toThrow("Transcription provider unavailable: model missing");
});

it("rejects invalid timing even if the transcript matches", async () => {
  const port: TranscriptionPort = {
    ...fakeProvider,
    async transcribe() { return { text: fixture.expectedText, elapsedMs: Number.NaN }; },
  };
  await expect(assertTranscriptionFixture(port, fixture))
    .rejects.toThrow("Transcription must report a finite, non-negative elapsedMs");
});
