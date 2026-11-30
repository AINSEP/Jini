// @vitest-environment jsdom
import { useDirtyGuard } from "@jini-ai/ui/panel-kit";
import { expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "../../../__tests__/fetch-query-support.js";
import { createFakeMenusPort } from "../hooks/menus-dependencies.hooks.js";
import { useMenuEditor } from "../hooks/use-menu-editor.hooks.js";
import { useRouteGuardedMenuEditor } from "../hooks/use-route-guarded-menu-editor.hooks.js";
import { createMenusDictionary } from "../menus-i18n/create-menus-dictionary.js";
import { MENU, stubKit } from "./menus-fixtures.js";

it("localizes the Menu router leave guard and honors cancellation after a locale change", async () => {
  const key = "You have unsaved changes. Leave without saving?";
  const spanish = "Tienes cambios sin guardar. ¿Salir sin guardar?";
  const german = "Du hast ungespeicherte Änderungen. Ohne Speichern verlassen?";
  const { t } = createMenusDictionary({ commonDictionary: { es: { [key]: spanish }, de: { [key]: german } } });
  const port = createFakeMenusPort({ menus: [MENU] });
  const kit = stubKit({ useDirtyGuard });
  const target = new EventTarget();
  const subscribeBeforeNavigation = (listener: (event: Event) => void) => {
    target.addEventListener("navigate", listener);
    return () => target.removeEventListener("navigate", listener);
  };
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    const { result, rerender, unmount } = renderHook(({ locale }) => useRouteGuardedMenuEditor({
      menuId: "m1", subscribeBeforeNavigation,
      useMenuEditorHook: required => useMenuEditor({ ...required, dependencies: {
        port, kit, navigate: vi.fn(), t: key => t({ locale, key }),
      } }),
    }), { initialProps: { locale: "es" } });
    await waitFor(() => expect(result.current.menu).toEqual(MENU));
    expect(target.dispatchEvent(new Event("navigate", { cancelable: true }))).toBe(true);
    expect(confirm.mock.calls).toEqual([]);
    act(() => result.current.setTitle({ next: "Unsaved menu" }));
    expect(target.dispatchEvent(new Event("navigate", { cancelable: true }))).toBe(false);
    expect(confirm.mock.calls).toEqual([[spanish]]);
    rerender({ locale: "de" });
    confirm.mockReturnValue(true);
    expect(target.dispatchEvent(new Event("navigate", { cancelable: true }))).toBe(true);
    expect(confirm.mock.calls).toEqual([[spanish], [german]]);
    await act(() => result.current.save());
    expect(target.dispatchEvent(new Event("navigate", { cancelable: true }))).toBe(true);
    expect(confirm.mock.calls).toEqual([[spanish], [german]]);
    unmount();
    expect(target.dispatchEvent(new Event("navigate", { cancelable: true }))).toBe(true);
    expect(confirm.mock.calls).toEqual([[spanish], [german]]);
  } finally {
    confirm.mockRestore();
  }
});
