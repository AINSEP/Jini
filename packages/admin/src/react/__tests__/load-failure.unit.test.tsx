// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { fakeAdminKit } from "../testing-kit.js";
import { renderWithAdminKit } from "./render-with-admin-kit.js";
import { LoadFailure } from "../components/LoadFailure.js";
import { loadFailureReason } from "../components/load-failure-reason.js";

it("says what failed and the server's reason, and Try again reloads", () => {
  const onRetry = vi.fn();
  const reason = loadFailureReason({ error: Object.assign(new Error("Database is locked"), { code: "STORE_BUSY" }), fallback: "failed" });
  render(<LoadFailure message="Could not load posts." detail={reason} onRetry={onRetry} t={(key) => key} />);
  expect(screen.getByRole("alert").textContent).toBe("Could not load posts.Database is locked (STORE_BUSY)Try again");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onRetry).toHaveBeenCalledOnce();
});

it("passes the original thrown value to the host notice", () => {
  const error = new Error("Could not read records.");
  const received = vi.fn();
  const kit = fakeAdminKit();
  renderWithAdminKit(
    <LoadFailure message="Could not load records." detail={error.message} error={error} onRetry={() => {}} t={(key) => key} />,
    { kit: { ...kit, components: { ...kit.components, LoadFailureNotice: (props) => { received(props); return null; } } } },
  );
  expect(received.mock.calls[0]?.[0].error).toBe(error);
});
