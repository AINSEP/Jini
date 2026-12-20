import { describe, expect, it } from "vitest";
import type { RoutineRow, RoutineSchedule } from "@jini-ai/core/contracts/site/routines";
import { createDictionaryTranslator } from "@jini-ai/core/text";
import { projectRoutineRow } from "../project-routine-row.js";

const row: RoutineRow = {
  id: "routine", name: "Reminder", prompt: "Remind me", schedule: { kind: "hourly", minute: 0 },
  target: { mode: "create_each_run" }, skillId: null, agentId: null, model: null, creatorId: "owner", enabled: true,
  nextRunAt: null, revision: 1, createdAt: 1, updatedAt: 1, lastRun: null,
};
const t = createDictionaryTranslator({ featureDictionary: {} });
const labelOf = ({ schedule, locale = "en" }: { schedule: RoutineSchedule; locale?: string }) =>
  projectRoutineRow({ row: { ...row, schedule }, locale, t }).scheduleLabel;
// The same formatter the label uses, so the expectations do not depend on this machine's ICU spacing.
const formatted = ({ at, timezone, locale }: { at: number; timezone: string; locale: string }) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(at));

describe("once and cron schedule labels", () => {
  // 2026-12-14T09:00Z is 09:00 in London, 04:00 in New York and 18:00 in Tokyo.
  const at = Date.parse("2026-12-14T09:00:00.000Z");

  it("shows a once time in the zone it was picked in, not the reader's", () => {
    expect(labelOf({ schedule: { kind: "once", at, timezone: "Europe/London" } })).toMatch(/^Once on Dec 14, 2026, 9:00\sAM \(Europe\/London\)$/u);
    expect(labelOf({ schedule: { kind: "once", at, timezone: "America/New_York" } })).toMatch(/^Once on Dec 14, 2026, 4:00\sAM \(America\/New_York\)$/u);
    expect(labelOf({ schedule: { kind: "once", at, timezone: "Asia/Tokyo" } })).toMatch(/^Once on Dec 14, 2026, 6:00\sPM \(Asia\/Tokyo\)$/u);
  });

  it("formats the once date and time with the row's locale", () => {
    const schedule: RoutineSchedule = { kind: "once", at, timezone: "Europe/Paris" };
    expect(labelOf({ schedule, locale: "fr" })).toBe(`Once on ${formatted({ at, timezone: "Europe/Paris", locale: "fr" })} (Europe/Paris)`);
    expect(labelOf({ schedule, locale: "fr" })).toContain("10:00");
  });

  it("translates the once and cron templates", () => {
    const translate = createDictionaryTranslator({ featureDictionary: { fr: {
      "Once on {datetime} ({timezone})": "Une fois le {datetime} ({timezone})",
      "Cron {expression} ({timezone})": "Cron {expression} ({timezone}), heure locale",
    } } });
    const schedule: RoutineSchedule = { kind: "once", at, timezone: "Europe/Paris" };
    expect(projectRoutineRow({ row: { ...row, schedule }, locale: "fr", t: translate }).scheduleLabel)
      .toBe(`Une fois le ${formatted({ at, timezone: "Europe/Paris", locale: "fr" })} (Europe/Paris)`);
    const cron: RoutineSchedule = { kind: "cron", expression: "0 9 * * MON", timezone: "Europe/Paris" };
    expect(projectRoutineRow({ row: { ...row, schedule: cron }, locale: "fr", t: translate }).scheduleLabel)
      .toBe("Cron 0 9 * * MON (Europe/Paris), heure locale");
  });

  it("shows a cron expression as written, with its zone", () => {
    expect(labelOf({ schedule: { kind: "cron", expression: "30 9 * * MON-FRI", timezone: "America/New_York" } })).toBe("Cron 30 9 * * MON-FRI (America/New_York)");
    expect(labelOf({ schedule: { kind: "cron", expression: "0 0 L * *", timezone: "UTC" } })).toBe("Cron 0 0 L * * (UTC)");
  });

  it("shows the kind's name for a schedule kind this build does not know, instead of breaking the table", () => {
    const fromNewerDaemon = { kind: "yearly", month: 1 } as unknown as RoutineSchedule;
    expect(labelOf({ schedule: fromNewerDaemon })).toBe("yearly");
  });
});

it("labels a skipped run Skipped", () => {
  const lastRun = { runId: "run", trigger: "scheduled", status: "skipped", startedAt: 5, completedAt: 5, projectId: "",
    conversationId: "", agentRunId: "", missedCount: 120, slotAt: 1, lastSlotAt: 4 } as const;
  const projected = projectRoutineRow({ row: { ...row, lastRun }, locale: "en", t });
  expect([projected.outcomeLabel, projected.conversationId]).toEqual(["Skipped", null]);
});

it("labels a limited generic run without requiring legacy conversation IDs", () => {
  const lastRun = { runId: "run", trigger: "scheduled", status: "limited", startedAt: 5, completedAt: 10 } as const;
  const projected = projectRoutineRow({ row: { ...row, lastRun }, locale: "en", t });
  expect([projected.outcomeLabel, projected.conversationId]).toEqual(["Limited", null]);
});
