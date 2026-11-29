// @vitest-environment jsdom
import { useState, type ButtonHTMLAttributes } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { defaultConversationListHooks } from "../../components/ConversationList.js";
import { ChatCleanupPanel, ChatCleanupSelectionActions } from "../ChatCleanupPanel.js";
import { useSelectedDeletion, type ChatCleanupClient, type ChatCleanupCopy } from "../chat-cleanup.hooks.js";

afterEach(cleanup);

it("the list's selection actions cancel the visible confirmation without deletion, then deletes exactly the accepted selection", async () => {
  const client: ChatCleanupClient = {
    setPinned: vi.fn(), preview: vi.fn(), apply: vi.fn(),
    deleteSelected: vi.fn(async ({ ids }) => ({ deleted: [...ids], kept: [] })),
  };
  const copy: ChatCleanupCopy = {
    dialog: { preview: "Preview", confirm: "Delete", expired: "Expired", choose: "Choose", partial: "Partial", count: () => "Count" },
    open: "Cleanup", done: "Done", olderThan: "Age", deleteSelected: ({ count }) => `Delete selected (${count})`,
    deleteSelectedBody: "Delete these?", untitled: "Untitled", reason: ({ reason }) => reason,
    errors: { notConfigured: "Unavailable", invalid: "Invalid", failed: "Failed" },
  };
  function Harness() {
    const [answer, setAnswer] = useState<((accepted: boolean) => void) | null>(null);
    const selection = useSelectedDeletion({ client, copy, hide: vi.fn(), onError: vi.fn(), clearError: vi.fn() });
    return <>
      <button onClick={() => selection.select({ ids: ["b", "a"] })}>Select</button>
      <ChatCleanupSelectionActions cleanup={{ ...selection, listHooks: defaultConversationListHooks, kit: { Button: "button" }, copy,
        open: true, setOpen: vi.fn(), olderThanDays: 90, setOlderThanDays: vi.fn(), togglePin: vi.fn(),
        visibleConversations: ({ conversations }) => conversations, error: null,
        useDialog: () => ({ state: "preview", count: 0, bytes: 0, kept: [], preview: vi.fn(), choose: vi.fn(), apply: vi.fn() }),
      }} confirm={() => new Promise<boolean>((resolve) => setAnswer(() => resolve))} />
      {answer && <div role="alertdialog">
        <button onClick={() => { answer(false); setAnswer(null); }}>Cancel</button>
        <button onClick={() => { answer(true); setAnswer(null); }}>Accept</button>
      </div>}
    </>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByText("Select"));
  fireEvent.click(screen.getByText("Delete selected (2)"));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(client.deleteSelected).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Cancel"));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(client.deleteSelected).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Delete selected (2)"));
  expect(client.deleteSelected).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Accept"));
  await waitFor(() => expect(client.deleteSelected).toHaveBeenCalledTimes(1));
  expect(client.deleteSelected).toHaveBeenCalledWith({ ids: ["b", "a"], confirm: true });
});

it.each([
  [true, [[false]]],
  [false, []],
])("closes the panel only after a partial-preview apply reports complete=%s", async (complete, closes) => {
  const client: ChatCleanupClient = { setPinned: vi.fn(), preview: vi.fn(), apply: vi.fn(), deleteSelected: vi.fn() };
  const copy: ChatCleanupCopy = {
    dialog: { preview: "Preview", confirm: "Delete", expired: "Expired", choose: "Choose", partial: "Some were kept",
      count: ({ count, bytes }) => `${count} chats, ${bytes} bytes` },
    open: "Cleanup", done: "Done", olderThan: "Age", deleteSelected: ({ count }) => `Delete selected (${count})`,
    deleteSelectedBody: "Delete these?", untitled: "Untitled", reason: ({ reason }) => reason,
    errors: { notConfigured: "Unavailable", invalid: "Invalid", failed: "Failed" },
  };
  const apply = vi.fn(async () => ({ complete }));
  const setOpen = vi.fn();
  function Harness() {
    const selection = useSelectedDeletion({ client, copy, hide: vi.fn(), onError: vi.fn(), clearError: vi.fn() });
    return <ChatCleanupPanel cleanup={{ ...selection, listHooks: defaultConversationListHooks, kit: { Button: "button" }, copy,
      open: true, setOpen, olderThanDays: 30, setOlderThanDays: vi.fn(), togglePin: vi.fn(),
      visibleConversations: ({ conversations }) => conversations, error: null,
      useDialog: () => ({ state: "partial", previewToken: "tok-a", count: 2, bytes: 10,
        kept: [{ id: "k1", title: "Kept chat", reason: "pinned" }], preview: vi.fn(), choose: vi.fn(), apply }),
    }} confirm={async () => true} />;
  }
  render(<Harness />);
  expect(screen.getByText("2 chats, 10 bytes")).toBeTruthy();
  expect(screen.getByText("Some were kept")).toBeTruthy();
  expect(screen.getByText("Kept chat: pinned")).toBeTruthy();
  fireEvent.click(screen.getByText("Delete"));
  await waitFor(() => expect(apply).toHaveBeenCalledWith({ previewToken: "tok-a", confirm: true }));
  await Promise.resolve();
  expect(setOpen.mock.calls).toEqual(closes);
});

const PANEL_COPY: ChatCleanupCopy = {
  dialog: { preview: "Preview", confirm: "Delete", expired: "Expired", choose: "Choose", partial: "Partial", count: () => "Count" },
  open: "Clean up chats", done: "Done", olderThan: "Delete chats older than (days)", deleteSelected: ({ count }) => `Delete selected (${count})`,
  deleteSelectedBody: "Delete these?", untitled: "Untitled", reason: ({ reason }) => reason,
  errors: { notConfigured: "Unavailable", invalid: "Invalid", failed: "Failed" },
};

function panelCleanup(overrides: Partial<Parameters<typeof ChatCleanupPanel>[0]["cleanup"]> = {}): Parameters<typeof ChatCleanupPanel>[0]["cleanup"] {
  return { listHooks: defaultConversationListHooks, kit: { Button: "button" }, copy: PANEL_COPY, open: false, setOpen: vi.fn(),
    olderThanDays: 30, setOlderThanDays: vi.fn(), selectedIds: [], select: vi.fn(), togglePin: vi.fn(),
    visibleConversations: ({ conversations }) => conversations, error: null, deleteSelected: vi.fn(),
    useDialog: () => ({ state: "preview", count: 0, bytes: 0, kept: [], preview: vi.fn(), choose: vi.fn(), apply: vi.fn() }), ...overrides };
}

it("the settings panel opens cleanup from a broom icon button with a hover tooltip, not a filled kit text button", () => {
  const setOpen = vi.fn();
  const Button = vi.fn((props: ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" {...props} />);
  render(<ChatCleanupPanel cleanup={panelCleanup({ setOpen, kit: { Button } })} confirm={async () => true} />);
  const toggle = screen.getByRole("button", { name: "Clean up chats" });
  expect(toggle.className).toBe("jini-chat-cleanup-toggle");
  expect(toggle.getAttribute("title")).toBe("Clean up chats");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.querySelector("svg")).not.toBeNull();
  expect(Button).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  expect(setOpen).toHaveBeenCalledExactlyOnceWith(true);
});

it("the open settings panel holds the age cleanup but leaves delete-selected to the chat list", () => {
  render(<ChatCleanupPanel cleanup={panelCleanup({ open: true, error: "Failed" })} confirm={async () => true} />);
  expect(screen.getByRole("button", { name: "Clean up chats" }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("spinbutton", { name: "Delete chats older than (days)" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Preview" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe("Failed");
  expect(screen.queryByText(/Delete selected/)).toBeNull();
});

it("the list's selection actions offer a quiet Done that leaves ticking mode", () => {
  const setOpen = vi.fn();
  const Button = vi.fn((props: ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" {...props} />);
  render(<ChatCleanupSelectionActions cleanup={panelCleanup({ open: true, setOpen, kit: { Button } })} confirm={async () => true} />);
  expect(screen.getByRole("button", { name: "Delete selected (0)" })).toHaveProperty("disabled", true);
  expect(Button.mock.calls.map(([props]) => (props as Record<string, unknown>)["data-variant"])).toEqual(["danger", "ghost"]);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(setOpen).toHaveBeenCalledExactlyOnceWith(false);
});
