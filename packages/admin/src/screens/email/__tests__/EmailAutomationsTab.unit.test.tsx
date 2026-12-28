// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { EmailAutomationsTab } from "../EmailAutomationsTab.js";

class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

it("shows the source's current readiness and opens the correct source by identity", async () => {
  const open = vi.fn();
  const load = async () => ({ automations: [
    { sourceId: "contact", senderId: "forms", label: "Contact form", eventName: "received",
      configured: true, enabled: true, readiness: { ready: false, blockers: ["durable_outbox_not_ready"] } },
    { sourceId: "feedback", senderId: "forms", label: "Feedback form", eventName: "received",
      configured: false, enabled: false, readiness: { ready: true, blockers: [] } },
  ] });
  render(<EmailAutomationsTab ApiError={ApiError} load={load} locale="en" open={open} />);
  const [contact, feedback] = await screen.findAllByRole("listitem");
  expect(within(contact!).getByText("Blocked")).toBeTruthy();
  expect(within(feedback!).getByText("Not configured")).toBeTruthy();
  await userEvent.click(within(contact!).getByRole("button", { name: "Open automation Contact form" }));
  expect(open).toHaveBeenCalledExactlyOnceWith({ senderId: "forms", sourceId: "contact" });
});

it("shows a denied read as a permission state", async () => {
  render(<EmailAutomationsTab ApiError={ApiError} load={async () => { throw new ApiError(403, "denied"); }} locale="en" />);
  expect(await screen.findByText("You don't have permission to see this.")).toBeTruthy();
  expect(screen.queryByText("No email automations are available.")).toBeNull();
});
