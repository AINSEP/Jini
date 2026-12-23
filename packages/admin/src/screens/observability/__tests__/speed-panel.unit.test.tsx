// @vitest-environment jsdom
import { render, screen, within } from "../../../__tests__/fetch-query-support.js";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { LaunchesPanel } from "../launches-panel.js";
import { SpeedPanel } from "../speed-panel.js";
import { INITIAL_SCOPE, sortRows, spanDepths, speedSince } from "../speed-rules.js";
import { TraceScopeBar } from "../trace-scope-bar.js";
import type { TracePort } from "../trace-port.js";

const t = (key: string) => key;
const row = { kind: "view", name: "/items/:id", count: 3, failed: 1, p50Ms: 200, p90Ms: 900, p95Ms: 1500, p99Ms: 1500, maxMs: 2000, totalMs: 3000, lastSeenAt: 1 };

function show(read: Partial<TracePort>) {
  const full: TracePort = { readTimings: async () => ({ rows: [row], truncated: false }), readExamples: async () => [], ...read };
  render(<SpeedPanel t={t} label="Pages" kinds={["view"]} scope={INITIAL_SCOPE} read={full} locale="en" />);
}

it("lists a measured page and opens its slowest examples", async () => {
  const readExamples = vi.fn(async () => []);
  show({ readExamples });
  await userEvent.setup().click(await screen.findByRole("button", { name: "/items/:id" }));
  expect(await screen.findByText("No examples were found for this time window.")).toBeVisible();
  expect(readExamples).toHaveBeenCalledWith(expect.objectContaining({ kind: "view", name: "/items/:id", since: expect.any(Number) }));
});

it("says how to turn recording on", async () => {
  const off = { recording: false, rows: [], truncated: false };
  show({ readTimings: async () => off });
  expect(await screen.findByText("Speed recording is off.")).toBeVisible();
});

it("opens an example into its steps in the order they started", async () => {
  const user = userEvent.setup();
  const span = { kind: "db.query", failed: false, durationMs: 5 };
  const readTraceSpans = vi.fn(async () => ({ truncated: true, spans: [
    { ...span, spanId: "b", parentSpanId: "a", name: "second", startedAt: 20 },
    { ...span, spanId: "a", parentSpanId: null, name: "first", startedAt: 10 },
  ] as never }));
  show({
    readExamples: async () => [{ at: 1, durationMs: 40, failed: false, outcome: null, traceId: "trace-1", attributes: {} }] as never,
    readTraceSpans,
  });
  await user.click(await screen.findByRole("button", { name: "/items/:id" }));
  await user.click(await screen.findByRole("button", { name: "Steps" }));
  const steps = await screen.findByRole("list", { name: "Steps" });
  expect([...steps.children].map((item) => item.firstElementChild?.textContent)).toEqual(["first", "second"]);
  expect(screen.getByText("Only the first steps are shown.")).toBeVisible();
  expect(readTraceSpans).toHaveBeenCalledWith({ traceId: "trace-1" });
});

it("clears recorded data only after the dialog is confirmed", async () => {
  const user = userEvent.setup();
  const clearTrace = vi.fn(async () => ({}) as never);
  const onScope = vi.fn();
  const read: TracePort = { readTimings: async () => ({ rows: [], truncated: false }), readExamples: async () => [], clearTrace };
  render(<TraceScopeBar t={t} read={read} scope={INITIAL_SCOPE} onScope={onScope} />);
  await user.click(screen.getByRole("button", { name: "Clear recorded data" }));
  expect(clearTrace).not.toHaveBeenCalled();
  const dialog = await screen.findByRole("alertdialog");
  // The confirm button's name also carries the question and its consequence.
  await user.click(within(dialog).getByRole("button", { name: "Clear recorded data — Clear recorded data?; cannot be undone" }));
  expect(await screen.findByText("Recorded data was cleared.")).toBeVisible();
  expect(clearTrace.mock.calls).toEqual([[]]);
  expect(onScope).toHaveBeenCalledWith({ ...INITIAL_SCOPE, revision: 1 });
});

it("asks for everything for all time, and orders rows and steps", () => {
  expect(speedSince({ window: "all", now: 5_000_000 })).toEqual({ since: 0 });
  expect(speedSince({ window: "hour", now: 5_000_000 })).toEqual({ since: 1_400_000 });
  const rows = [{ ...row, name: "a", count: 1 }, { ...row, name: "b", count: 9 }];
  expect(sortRows({ rows, sort: { column: "count", descending: true } }).map((item) => item.name)).toEqual(["b", "a"]);
  // A parent cycle must not hang the walk.
  expect([...spanDepths({ spans: [{ spanId: "x", parentSpanId: "y" }, { spanId: "y", parentSpanId: "x" }] })]).toEqual([["x", 1], ["y", 1]]);
});

it("says recording is off instead of reporting that no launches happened", async () => {
  render(<LaunchesPanel t={t} locale="en" scope={INITIAL_SCOPE} read={async () => ({ launches: [], truncated: false, recording: false })} />);
  expect(await screen.findByText("Speed recording is off.")).toBeVisible();
  expect(screen.queryByText("No launches were recorded in this time window.")).toBeNull();
});
