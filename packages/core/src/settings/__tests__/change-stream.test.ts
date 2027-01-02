import { describe, expect, it, vi } from "vitest";
import {
  SETTINGS_HTTP_ERRORS, advanceSettingsCursor, buildSettingsResumeFrame, latestVisibleSettingsSeq, resolveSettingsResumePoint, settingsStreamHeaders,
} from "../index.js";

const visible = (...seqs: number[]) => vi.fn(async ({ sinceSeq }: { sinceSeq: number }) => seqs.find((seq) => seq > sinceSeq));

describe("settings change stream positions", () => {
  it.each([
    [undefined, undefined, 9, false], ["", undefined, 9, false], ["", "4", 9, false], [undefined, "4", 4, true], [undefined, "", 9, false],
    [undefined, 4, 9, false], ["6", "4", 6, true], ["0", undefined, 0, true], ["9", undefined, 9, true], ["10", undefined, 9, false],
    ["-1", undefined, 9, false], ["Infinity", undefined, 9, false], ["x", undefined, 9, false],
  ])("Last-Event-ID %j with afterRevision %j resumes at %i (replayed %s)", (lastEventId, afterRevision, cursor, replayed) => {
    expect(resolveSettingsResumePoint({ lastEventId, afterRevision, head: 9 })).toEqual({ cursor, replayed });
  });

  it("finds the newest readable position in logarithmic reads, never one past the head", async () => {
    const readNextSeq = visible(3, 7, 950);
    expect(await latestVisibleSettingsSeq({ head: 900, readNextSeq })).toBe(7);
    expect(readNextSeq.mock.calls.length).toBeLessThanOrEqual(12);
    expect(await latestVisibleSettingsSeq({ head: 900, readNextSeq: visible() })).toBe(0);
    expect(await latestVisibleSettingsSeq({ head: 950, readNextSeq: visible(3, 7, 950) })).toBe(950);
  });

  it("gives an id only to a page without a position, and never moves it back or writes after close", async () => {
    const fresh = { cursor: 9, replayed: false };
    const frame = (optional: { resume?: typeof fresh; closed?: boolean; emitted?: number } = {}) => buildSettingsResumeFrame({
      head: 9, resume: optional.resume ?? fresh, readNextSeq: visible(2), isClosed: () => optional.closed ?? false, lastEmittedId: () => optional.emitted ?? 9,
    });
    expect(await frame()).toBe('id: 2\nevent: settings-resume\ndata: {"replayed":false}\n\n');
    expect(await frame({ emitted: 12 })).toBe('event: settings-resume\ndata: {"replayed":false}\n\n');
    expect(await frame({ closed: true })).toBeUndefined();
    expect(await frame({ resume: { cursor: 4, replayed: true } })).toBe('event: settings-resume\ndata: {"replayed":true}\n\n');
  });

  it("skips to the head only after a short page", () => {
    const page = { cursor: 4, batchCursor: 6, pageSize: 2, ledgerHead: 50 };
    expect(advanceSettingsCursor({ ...page, examinedCount: 1 })).toBe(50);
    expect(advanceSettingsCursor({ ...page, examinedCount: 2 })).toBe(6);
  });

  it("omits Connection on HTTP/2 only", () => {
    expect(settingsStreamHeaders({ httpVersionMajor: 1 })).toMatchObject({ Connection: "keep-alive" });
    expect(settingsStreamHeaders({ httpVersionMajor: 2 })).not.toHaveProperty("Connection");
  });

  it("has a fixed sentence for every mapped settings error", () => {
    for (const rung of Object.values(SETTINGS_HTTP_ERRORS)) expect(rung.message).toMatch(/\.$/);
  });
});
