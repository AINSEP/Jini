// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ExternalMcpAddFormSection } from "../ExternalMcpPanelSections.js";

it("focuses the first field on open and closes on Escape without cancelling the draft", () => {
  const onClose = vi.fn();
  const onCancel = vi.fn();
  const props = {
    kit: { SourceConfigAddForm: () => <input aria-label="Name" /> },
    deps: { EXTERNAL_MCP_ADD_FORM_HANDLE: "add-form" },
    open: true, fieldSpecs: [], canTest: false, testing: false, testResult: undefined,
    addForm: { values: {}, submit: vi.fn() }, onTest: vi.fn(), onCancel, onClose,
  } as unknown as Parameters<typeof ExternalMcpAddFormSection>[0];
  render(<ExternalMcpAddFormSection {...props} />);

  const field = screen.getByRole("textbox", { name: "Name" });
  expect(document.activeElement).toBe(field);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
  expect(onCancel).not.toHaveBeenCalled();
});
