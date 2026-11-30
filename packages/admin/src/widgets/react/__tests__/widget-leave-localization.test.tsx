import type { ReactNode } from "react";
import { useDirtyGuard } from "@jini-ai/ui/panel-kit";
import { expect, it, vi } from "vitest";
import { act, renderHook, testAdminKit, waitFor } from "../../../__tests__/fetch-query-support.js";
import { AdminKitProvider } from "../../../react/kit.js";
import { createMemoryWidgetsApi } from "../../adapters/memory.js";
import type { AdminWidget } from "../../models.js";
import { useWiredWidgetInstanceEditor } from "../hooks/use-widget-instance-editor.hooks.js";
import { WidgetsOptionsContext, WidgetsPortsContext, type WidgetsReactOptions } from "../hooks/WidgetsPorts.hooks.js";
import { createWidgetsDictionary } from "../widgets-i18n/create-widgets-dictionary.js";

const widget: AdminWidget = {
  id: "w1", workspaceId: "ws1", slug: "hero", title: "Hero", status: "active", widgetType: "text",
  config: { body: "Saved body" }, updatedAt: "2026-11-01T00:00:00Z", version: 1,
};
const kit = { ...testAdminKit, hooks: { ...testAdminKit.hooks, useDirtyGuard } };

it.each([
  { locale: "es", field: "title", message: "Tienes cambios sin guardar. ¿Salir sin guardar?" },
  { locale: "de", field: "config", message: "Du hast ungespeicherte Änderungen. Ohne Speichern verlassen?" },
])("localizes Widget $field leave confirmation in $locale and clears it after saving", async ({ locale, field, message }) => {
  const api = createMemoryWidgetsApi({ widgets: [widget] });
  const { t } = createWidgetsDictionary({ commonDictionary: {
    [locale]: { "You have unsaved changes. Leave without saving?": message },
  } });
  const options: WidgetsReactOptions = {
    locale, t: key => t({ locale, key }), defaultConfig: () => ({ body: "" }), widgetTypes: [],
    slots: { ConfigFields: () => null, AddControl: () => null },
  };
  const ports = { widgetsApi: api, widgetsNavigation: { navigate: vi.fn() } };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AdminKitProvider kit={kit}>
      <WidgetsPortsContext.Provider value={ports}>
        <WidgetsOptionsContext.Provider value={options}>{children}</WidgetsOptionsContext.Provider>
      </WidgetsPortsContext.Provider>
    </AdminKitProvider>
  );
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    const { result } = renderHook(() => useWiredWidgetInstanceEditor({ widgetId: "w1", widgetType: null }), { wrapper });
    await waitFor(() => expect(result.current.widget).toEqual(widget));
    expect(result.current.confirmLeave()).toBe(true);
    expect(confirm.mock.calls).toEqual([]);
    act(() => {
      if (field === "title") result.current.setTitle("Unsaved title");
      else result.current.setConfig({ body: "Unsaved body" });
    });
    expect(result.current.confirmLeave()).toBe(false);
    expect(confirm.mock.calls).toEqual([[message]]);
    confirm.mockReturnValue(true);
    expect(result.current.confirmLeave()).toBe(true);
    expect(confirm.mock.calls).toEqual([[message], [message]]);
    await act(() => result.current.save());
    expect(result.current.confirmLeave()).toBe(true);
    expect(confirm.mock.calls).toEqual([[message], [message]]);
  } finally {
    confirm.mockRestore();
  }
});
