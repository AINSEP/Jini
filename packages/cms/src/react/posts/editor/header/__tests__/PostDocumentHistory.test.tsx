import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PostDocumentHistory } from "../PostDocumentHistory.js";

function snapshot(title: string, text: string) {
  return { title, bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] } };
}

it("compares the saved text and restores only when the editor permits leaving the draft", async () => {
  const confirmRestore = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  const onRestore = vi.fn(async () => {});
  const revisions = [{ id: "older", seq: 1, recordedAt: "2026-01-01", document: snapshot("Earlier title", "Earlier paragraph") }];
  render(<PostDocumentHistory
    current={{ ...snapshot("Saved title", "Saved paragraph"), version: 2 }}
    revisions={revisions} confirmRestore={confirmRestore} onRestore={onRestore} t={key => key}
  />);
  fireEvent.click(screen.getByText("Revision history"));
  fireEvent.change(screen.getByLabelText("Compare with saved document"), { target: { value: "older" } });
  const prior = within(screen.getByRole("region", { name: "Selected revision" }));
  const current = within(screen.getByRole("region", { name: "Saved document" }));
  expect(prior.getByText("Earlier paragraph")).toBeVisible();
  expect(current.getByText("Saved paragraph")).toBeVisible();
  const restore = screen.getByRole("button", { name: "Restore title and document" });
  fireEvent.click(restore);
  expect(onRestore).not.toHaveBeenCalled();
  fireEvent.click(restore);
  await waitFor(() => expect(onRestore).toHaveBeenCalledExactlyOnceWith({ revisionId: "older", expectedVersion: 2 }));
});
