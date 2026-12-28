import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PostBlockPicker } from "../PostBlockPicker.js";

it("checks the canonical media node with the live schema before inserting", async () => {
  const check = vi.fn();
  const nodeFromJSON = vi.fn(() => ({ check }));
  const insertBlocks = vi.fn(() => {
    expect(check).toHaveBeenCalledTimes(1);
    return true;
  });
  const { container } = render(<PostBlockPicker schema={{ nodeFromJSON }} insertBlocks={insertBlocks}
    pickMedia={async () => ({ id: "asset-1", alt: "River" })} t={key => key} />);
  container.querySelector("details")!.open = true;
  fireEvent.click(screen.getByRole("button", { name: "Media from library" }));
  const blocks = [{ type: "media", attrs: { assetId: "asset-1", transformName: "public", alt: "River" } }];
  await waitFor(() => expect(insertBlocks).toHaveBeenCalledExactlyOnceWith(blocks));
  expect(nodeFromJSON).toHaveBeenCalledExactlyOnceWith({ type: "doc", content: blocks });
});

it("leaves the document untouched if a pattern fails schema validation", () => {
  const insertBlocks = vi.fn(() => true);
  const schema = { nodeFromJSON: () => ({ check() { throw new Error("Invalid fragment"); } }) };
  const { container } = render(<PostBlockPicker schema={schema} insertBlocks={insertBlocks}
    pickMedia={async () => null} t={key => key} />);
  container.querySelector("details")!.open = true;
  fireEvent.click(screen.getByRole("button", { name: "Quote" }));
  expect(insertBlocks).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("Could not insert this block.");
});
