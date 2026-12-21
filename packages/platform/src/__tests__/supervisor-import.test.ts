import { expect, it, vi } from "vitest";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

it("only supervises when Node runs the script, so importing the exported subpath leaves the importer alone", async () => {
  // Stubbed so a regression fails this test rather than exiting or killing the test runner's group.
  const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
  const listeners = process.listenerCount("disconnect");

  await import("../process/supervisor.js");

  expect(spawn).not.toHaveBeenCalled();
  expect(exit).not.toHaveBeenCalled();
  expect(kill).not.toHaveBeenCalled();
  expect(process.listenerCount("disconnect")).toBe(listeners);
});
