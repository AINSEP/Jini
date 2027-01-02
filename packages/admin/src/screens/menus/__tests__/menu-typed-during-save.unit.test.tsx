// @vitest-environment jsdom
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "../../../__tests__/fetch-query-support.js";
import { createFakeMenusPort } from "../hooks/menus-dependencies.hooks.js";
import { useMenuEditor } from "../hooks/use-menu-editor.hooks.js";
import { MENU, stubKit } from "./menus-fixtures.js";

/** @file Typing while a menu is being saved is never replaced by the save's response. */

function held() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return { gate, release };
}
const label = (text: string) => ({ path: [0], fn: (item: (typeof MENU.items)[number]) => ({ ...item, label: text }) });

async function editor() {
  const port = createFakeMenusPort({ menus: [{ ...MENU, mode: "html", html: "<nav>old</nav>" }] });
  const { gate, release } = held();
  const update = port.updateMenuTree;
  port.updateMenuTree = vi.fn(async (input) => { await gate; return update(input); });
  const hook = renderHook(() => useMenuEditor({ menuId: "m1", dependencies: { port, navigate: vi.fn(), t: (k) => k, kit: stubKit() } }));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return { ...hook, release };
}

it("keeps menu items and HTML edited during an update, still marked as unsaved", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const { result, release } = await editor();
  act(() => { result.current.changeAt(label("Start")); result.current.setHtml("<nav>new</nav>"); });
  let saving!: Promise<void>;
  act(() => { saving = result.current.save(); });
  act(() => { result.current.changeAt(label("Start here")); result.current.setHtml("<nav>newer</nav>"); });
  await act(async () => { release(); await saving; });
  expect(result.current.items[0]?.label).toBe("Start here");
  expect(result.current.html).toBe("<nav>newer</nav>");
  expect(result.current.menu).toMatchObject({ version: 2, html: "<nav>new</nav>" });
  expect(result.current.confirmLeave()).toBe(false);
  await act(async () => { await result.current.save(); });
  expect(result.current.menu).toMatchObject({ version: 3, html: "<nav>newer</nav>" });
  expect(result.current.confirmLeave()).toBe(true);
  confirm.mockRestore();
});

it("carries edits made during a create into the new menu's editor", async () => {
  const port = createFakeMenusPort();
  const { gate, release } = held();
  const create = port.createMenu;
  port.createMenu = async (input) => { await gate; return create(input); };
  const { result } = renderHook(() => {
    const [menuId, setMenuId] = useState<string | null>(null);
    return useMenuEditor({ menuId, dependencies: { port, navigate: (path) => setMenuId(path.split("/").pop()!), t: (k) => k, kit: stubKit() } });
  });
  act(() => { result.current.setSlug({ next: "footer" }); result.current.setTitle({ next: "Footer" }); });
  let saving!: Promise<void>;
  act(() => { saving = result.current.save(); });
  act(() => result.current.setTitle({ next: "Footer links" }));
  await act(async () => { release(); await saving; });
  await waitFor(() => expect(result.current.menu).not.toBeNull());
  expect(result.current.menu?.title).toBe("Footer");
  expect(result.current.title).toBe("Footer links");
});
