import { describe, expect, it } from "vitest";
import { assertTranscriptionFixture } from "../index.js";

const hearing = (text: string) => ({ isAvailable: async () => ({ available: true }), transcribe: async () => ({ text, elapsedMs: 1 }) });
const fixture = { wavBuffer: new Uint8Array(), expectedText: "Well, don't stop the well-known show." };
const check = (heard: string, maxWrongWords: number) => assertTranscriptionFixture(hearing(heard), fixture, { wordMatch: { maxWrongWords } });

describe("word matching in a transcription fixture", () => {
  it("is exact unless asked", async () => {
    await expect(assertTranscriptionFixture(hearing("well don't stop the well known show"), fixture)).rejects.toThrow("Expected transcript");
  });

  it("ignores capitals and punctuation", async () => {
    await expect(check("well dont STOP the well known show", 0)).resolves.toMatchObject({ elapsedMs: 1 });
    await expect(check("Well, don’t stop — the well known show!", 0)).resolves.toBeDefined();
  });

  it("allows the stated number of wrong words and no more", async () => {
    await expect(check("well don't shop the well known shoe", 2)).resolves.toBeDefined();
    await expect(check("well don't shop the well known shoe", 1)).rejects.toThrow("2 wrong words, at most 1");
  });

  it.each([
    ["a dropped word", "well don't stop the well known"],
    ["an added word", "well don't stop the very well known show"],
    ["one dropped and another added", "don't stop the well known show tonight"],
  ])("still fails on %s", async (_name, heard) => {
    await expect(check(heard, 100)).rejects.toThrow("dropped or added");
  });

  it.each([-1, 0.5, Number.NaN])("refuses %s as a number of wrong words", async (count) => {
    await expect(check(fixture.expectedText, count)).rejects.toThrow("maxWrongWords");
  });
});
