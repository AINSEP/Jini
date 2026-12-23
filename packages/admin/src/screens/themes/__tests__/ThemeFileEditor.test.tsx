// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { AdminRequestFn } from "../../../contracts/admin-request.js";
import { ThemeFileEditor } from "../ThemeFileEditor.js";

it("follows the saved hash, retains a conflicting draft and reloads only on request", async () => {
  const request = vi.fn<AdminRequestFn>()
    .mockResolvedValueOnce({ content: "start", hash: "a".repeat(64) })
    .mockResolvedValueOnce({ hash: "b".repeat(64) })
    .mockRejectedValueOnce({ status: 409, code: "VERSION_CONFLICT" })
    .mockResolvedValueOnce({ content: "newer", hash: "c".repeat(64) });
  render(<ThemeFileEditor workspaceId="w" themeId="t" path="a.css" request={request as AdminRequestFn} t={key => key} />);
  const editor = await screen.findByRole("textbox");
  for (const [index, text, hash] of [[1, "saved", "a"], [2, "draft", "b"]] as const) {
    await waitFor(() => expect(editor).not.toHaveAttribute("readonly"));
    fireEvent.change(editor, { target: { value: text } });
    fireEvent.click(screen.getByText("Save"));
    expect(request.mock.calls[index]?.[1]?.init).toEqual({ method: "PUT",
      body: JSON.stringify({ path: "a.css", content: text, expectedHash: hash.repeat(64) }) });
  }
  expect(await screen.findByRole("alert")).toHaveTextContent("Your changes were not saved");
  expect(editor).toHaveValue("draft");
  fireEvent.click(screen.getByText("Reload"));
  await waitFor(() => expect(editor).toHaveValue("newer"));
});
