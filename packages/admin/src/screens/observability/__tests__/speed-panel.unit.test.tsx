// @vitest-environment jsdom
import { render, screen } from "../../../__tests__/fetch-query-support.js";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { SpeedReader } from "../hooks/use-speed.hooks.js";
import { SpeedPanel } from "../speed-panel.js";

const t = (key: string) => key;
const row = { kind: "view", name: "/items/:id", count: 3, failed: 1, p50Ms: 200, p90Ms: 900, p95Ms: 1500, p99Ms: 1500, maxMs: 2000, totalMs: 3000, lastSeenAt: 1 };

function show(read: Partial<SpeedReader>) {
  const full: SpeedReader = { readTimings: async () => ({ rows: [row], truncated: false }), readExamples: async () => [], ...read };
  render(<SpeedPanel t={t} read={full} locale="en" />);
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
