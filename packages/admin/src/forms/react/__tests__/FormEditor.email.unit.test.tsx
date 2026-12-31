import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "./harness.js";
import { reactModuleUi } from "../../../core/react/module-ui.js";
import { createMemoryFormsApi } from "../../adapters/memory.js";
import { fakeFormsCatalog } from "../../__tests__/fakes/forms-catalog.js";
import type { AdminFormDefinition } from "../../models.js";
import type { FormTab } from "../../rules.js";
import { forms, FormsOptionsContext, FormsPortsContext } from "../index.js";
import { useWiredFormEditor } from "../hooks/use-form-editor.hooks.js";
import { FormEditor } from "../pages/FormEditor.js";

afterEach(cleanup);

function mount({ emailTab = true, tab = "email", ...form }: Partial<AdminFormDefinition> & { emailTab?: boolean; tab?: FormTab } = {}) {
  const formsApi = createMemoryFormsApi({}, { forms: [{
    id: "f1", name: "Contact", slug: "contact", status: "active", version: 1, createdAt: "", updatedAt: "",
    notify: { enabled: false, recipients: [] },
    fields: [
      { id: "name", label: "Name", required: false, type: "text" },
      { id: "topic", label: "Topic", required: true, type: "select", options: [
        { value: "order", label: "Orders" }, { value: "invoice", label: "Invoices" },
      ] },
    ],
    ...form,
  }] });
  const navigate = vi.fn();
  const listeners = new Set<() => void>();
  const formsEvents = { subscribe: ({ onRefresh }: { onRefresh: () => void }) => {
    listeners.add(onRefresh);
    return () => { listeners.delete(onRefresh); };
  } };
  const ports = { formsApi, formsCatalog: fakeFormsCatalog(), formsTrash: formsApi.trash, formsNavigation: { navigate }, formsEvents };
  const view = (active: FormTab) => <FormsPortsContext.Provider value={ports}>
    <FormsOptionsContext.Provider value={{ emailTab }}>
      <FormEditor formId="contact" tab={active} useFormEditorHook={useWiredFormEditor} />
    </FormsOptionsContext.Provider>
  </FormsPortsContext.Provider>;
  const { rerender } = render(view(tab));
  return {
    formsApi, navigate, switchTab: (active: FormTab) => rerender(view(active)),
    refresh: () => act(() => { for (const listener of listeners) listener(); }),
  };
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const change = (label: string, value: string, index = 0) => fireEvent.change(screen.getAllByLabelText(label)[index]!, { target: { value } });

describe("Email routing", () => {
  it("only advertises the route to opted-in hosts", async () => {
    expect(Object.keys(forms({ ui: reactModuleUi }).react.pages.editor.tabs)).toEqual(["fields", "submissions"]);
    expect(Object.keys(forms({ ui: reactModuleUi }, { emailTab: true }).react.pages.editor.tabs)).toEqual(["fields", "email", "submissions"]);
    const { navigate } = mount({ emailTab: false, tab: "fields" });
    const fields = await screen.findByRole("tab", { name: "Fields" });
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    fireEvent.keyDown(fields, { key: "ArrowRight" });
    expect(navigate).toHaveBeenCalledWith({ base: "/admin", routePath: "/forms/contact/submissions" });
  });

  it("navigates in strip order, preserves the draft and prompts before leaving", async () => {
    const { navigate, switchTab } = mount({ tab: "fields" });
    const fields = await screen.findByRole("tab", { name: "Fields" });
    expect(screen.queryByRole("switch", { name: "Email me new answers" })).toBeNull();
    fireEvent.keyDown(fields, { key: "ArrowRight" });
    expect(navigate).toHaveBeenCalledWith({ base: "/admin", routePath: "/forms/contact/email" });
    expect(screen.getByRole("tab", { name: "Email" })).toHaveFocus();
    switchTab("email");
    change("Default recipients", "contact@example.org");
    switchTab("fields");
    switchTab("email");
    expect(screen.getByLabelText("Default recipients")).toHaveValue("contact@example.org");
    fireEvent.click(screen.getByRole("link", { name: "Back to forms" }));
    expect(await screen.findByText("Discard unsaved changes?")).toBeVisible();
  });

  it("keeps routes absent for a legacy form, then writes all conditions and explicitly clears removed rules", async () => {
    const { formsApi } = mount();
    fireEvent.click(await screen.findByRole("switch", { name: "Email me new answers" }));
    change("Default recipients", "team@example.org, backup@example.org");
    click("Save");
    await waitFor(() => expect(formsApi.forms[0]!.version).toBe(2));
    expect(formsApi.forms[0]!.notify).toStrictEqual({ enabled: true, recipients: ["team@example.org", "backup@example.org"] });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
    click("Add rule");
    change("Value", "Sam");
    change("Comparison", "notEquals");
    click("Add condition");
    change("Form field", "topic", 1);
    expect(screen.getByRole("option", { name: "Invoices" })).toHaveValue("invoice");
    change("Value", "invoice", 1);
    click("Add condition");
    change("Comparison", "empty", 2);
    expect(screen.getAllByLabelText("Value")).toHaveLength(2);
    change("Comparison", "notEmpty", 2);
    expect(screen.getAllByLabelText("Value")).toHaveLength(2);
    change("Send to", "orders@example.org");
    click("Save");
    await waitFor(() => expect(formsApi.forms[0]!.notify.routes).toEqual([{
      recipients: ["orders@example.org"], when: { match: "all", rules: [
        { field: "name", op: "notEquals", value: "Sam" },
        { field: "topic", op: "equals", value: "invoice" },
        { field: "name", op: "notEmpty", value: "" },
      ] },
    }]));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
    fireEvent.click(screen.getAllByRole("button", { name: "Remove condition" })[1]!);
    expect(screen.getAllByLabelText("Form field")).toHaveLength(2);
    click("Remove rule");
    click("Save");
    await waitFor(() => expect(formsApi.forms[0]!.notify.routes).toEqual([]));
  });

  it("keeps an orphan visible until the user picks an exposed HTML answer", async () => {
    const { formsApi } = mount({ mode: "html", html: '<input name="name">', fields: [{ id: "name", label: "Name", type: "text", required: true }],
      notify: { enabled: true, recipients: [], routes: [{ recipients: ["team@example.org"], when: { match: "all", rules: [{ field: "gone", op: "empty", value: "" }] } }] } });
    expect(await screen.findByText(/This field was renamed/)).toBeVisible();
    expect(screen.getByLabelText("Form field")).toHaveValue("gone");
    change("Form field", "name");
    expect(screen.queryByText(/This field was renamed/)).toBeNull();
    expect(screen.getByLabelText("Comparison")).toHaveValue("empty");
    expect(screen.queryByLabelText("Value")).toBeNull();
    click("Save");
    await waitFor(() => expect(formsApi.forms[0]!.notify.routes?.[0]?.when.rules[0]?.field).toBe("name"));
  });

  it("protects an email-only edit during refresh and replaces it only after confirmed reload", async () => {
    const { formsApi, refresh } = mount();
    await screen.findByLabelText("Default recipients");
    click("Add rule");
    await formsApi.updateFormDefinition({ id: "f1" }, { notify: { enabled: true, recipients: ["new@example.org"] } });
    await refresh();
    fireEvent.click(await screen.findByRole("button", { name: "Reload form" }));
    const dialog = await screen.findByRole("dialog", { name: "Reload form" });
    expect(screen.getByLabelText("Send to")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reload form" }));
    await screen.findByDisplayValue("new@example.org");
    expect(screen.queryByLabelText("Send to")).toBeNull();
  });
});

it("places the missing-field warning directly below its condition row and links only that field", async () => {
  mount({ notify: { enabled: true, recipients: [], routes: [{
    recipients: ["team@example.org"], when: { match: "all", rules: [
      { field: "name", op: "notEmpty", value: "" },
      { field: "gone", op: "equals", value: "order" },
    ] },
  }] } });
  const warning = await screen.findByText(/This field was renamed/);
  const [valid, missing] = screen.getAllByLabelText("Form field");
  expect(valid).not.toHaveAttribute("aria-describedby");
  expect(missing).toHaveAttribute("aria-invalid", "true");
  expect(missing).toHaveAccessibleDescription(warning.textContent!);
  expect(missing!.closest(".field-row")?.nextElementSibling).toBe(warning);
  change("Form field", "topic", 1);
  expect(warning).not.toBeInTheDocument();
  expect(missing).not.toHaveAttribute("aria-describedby");
  expect(missing).toHaveAttribute("aria-invalid", "false");
});
