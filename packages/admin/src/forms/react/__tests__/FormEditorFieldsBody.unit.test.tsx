import { fireEvent, render as renderPlain, screen, type RenderOptions } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { AdminFormDefinition } from "../../models.js";
import { FormsCatalogScope } from "./catalog-scope.js";
import { FormEditorFieldsBody, type FormEditorFieldsBodyProps } from "../components/FormEditorFieldsBody.js";

/**
 * @file `FormEditorFieldsBody` in isolation: the name/slug inputs, the Builder/HTML switch, and the
 * action row (copy embed, feedback, disable/enable, save/create) for new vs existing forms.
 */

const t = (key: string) => key;
// The fields table reads the forms catalog from the module scope.
const render = (ui: React.ReactElement, options: RenderOptions = {}) => renderPlain(ui, { wrapper: FormsCatalogScope, ...options });
const providers = [
  { id: "builtin", label: "Built-in inbox", fields: [], answers: "Answers stay in the built-in inbox.", validation: "Built-in checks apply.", frameOrigins: [], available: true },
  { id: "formspree", label: "Formspree", fields: [{ key: "endpoint", label: "Public form endpoint", type: "url" as const }], answers: "Answers go directly to your Formspree account.", validation: "Browser and Formspree validation apply.", helpText: "Enable the selected plugin before collecting answers.", frameOrigins: [], available: true },
];

function savedForm(status: AdminFormDefinition["status"]): AdminFormDefinition {
  return { id: "f1", name: "Contact", slug: "contact", status, fields: [], notify: { enabled: false, recipients: [] }, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };
}

function props(overrides: Partial<FormEditorFieldsBodyProps> = {}): FormEditorFieldsBodyProps {
  return {
    name: "Contact", onNameChange: vi.fn(), slug: "contact", onSlugChange: vi.fn(), isNew: false,
    fields: [], existingFieldIds: [], onFieldsChange: vi.fn(), form: savedForm("active"), saving: false,
    onStatusToggle: vi.fn(), onSave: vi.fn(), t, mode: "builder", onModeChange: vi.fn(), html: "<form></form>",
    providers, onHtmlChange: vi.fn(), onCopyEmbed: vi.fn(), copyFeedback: null, ...overrides,
  };
}

describe("FormEditorFieldsBody inputs", () => {
  it("explains live protection defaults, exported limits and embed requirements", () => {
    render(<FormEditorFieldsBody {...props()} />);
    expect(screen.getByText("Basic spam protection is on.").textContent).toBe("Basic spam protection is on.");
    expect(screen.getByText("Hidden-field checks, submission timing when available, duplicate suppression, and rate limits.").textContent).toBe("Hidden-field checks, submission timing when available, duplicate suppression, and rate limits.");
    expect(screen.getByText("Live server defaults: wait 1 second; up to 5 submissions per minute per IP address and form.").textContent).toBe("Live server defaults: wait 1 second; up to 5 submissions per minute per IP address and form.");
    expect(screen.getByText("Exported forms use their destination's protection; timing and duplicate suppression may be unavailable. Custom embeds need the generated hidden controls for hidden-field checks.").textContent).toBe("Exported forms use their destination's protection; timing and duplicate suppression may be unavailable. Custom embeds need the generated hidden controls for hidden-field checks.");
  });
  it("sends name and slug edits to their callbacks", () => {
    const p = props();
    render(<FormEditorFieldsBody {...p} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "N" } });
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "s" } });
    expect(p.onNameChange).toHaveBeenCalledWith("N");
    expect(p.onSlugChange).toHaveBeenCalledWith("s");
  });

  it("locks the slug for an existing form", () => {
    render(<FormEditorFieldsBody {...props()} />);
    expect((screen.getByLabelText("Slug") as HTMLInputElement).disabled).toBe(true);
  });

  it("keeps the slug editable for a new form", () => {
    render(<FormEditorFieldsBody {...props({ isNew: true, form: null })} />);
    expect((screen.getByLabelText("Slug") as HTMLInputElement).disabled).toBe(false);
  });
});

describe("FormEditorFieldsBody mode switch", () => {
  it("marks Builder pressed and shows the fields table in builder mode", () => {
    const { container } = render(<FormEditorFieldsBody {...props()} />);
    expect(screen.getByRole("button", { name: "Builder" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Builder" }).className).toBe("is-active");
    expect(screen.getByRole("button", { name: "HTML" }).getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector(".table-scroll")).not.toBeNull();
    expect(screen.queryByLabelText("Form HTML")).toBeNull();
  });

  it("marks HTML pressed and shows the source textarea in html mode", () => {
    const { container } = render(<FormEditorFieldsBody {...props({ mode: "html" })} />);
    expect(screen.getByRole("button", { name: "HTML" }).className).toBe("is-active");
    expect(screen.getByRole("button", { name: "Builder" }).className).toBe("");
    expect((screen.getByLabelText("Form HTML") as HTMLTextAreaElement).value).toBe("<form></form>");
    expect(container.querySelector(".table-scroll")).toBeNull();
  });

  it("reports mode clicks and HTML edits", () => {
    const p = props({ mode: "html" });
    render(<FormEditorFieldsBody {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Builder" }));
    fireEvent.click(screen.getByRole("button", { name: "HTML" }));
    fireEvent.change(screen.getByLabelText("Form HTML"), { target: { value: "<p>" } });
    expect(p.onModeChange).toHaveBeenNthCalledWith(1, "builder");
    expect(p.onModeChange).toHaveBeenNthCalledWith(2, "html");
    expect(p.onHtmlChange).toHaveBeenCalledWith("<p>");
  });
});

describe("FormEditorFieldsBody actions", () => {
  it("offers copy-embed, a warning Disable and Save for an active saved form", () => {
    const p = props();
    render(<FormEditorFieldsBody {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy HTML embed" }));
    fireEvent.click(screen.getByRole("button", { name: "Disable" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("button", { name: "Disable" }).className).toBe("btn-warning");
    expect(p.onCopyEmbed).toHaveBeenCalledTimes(1);
    expect(p.onStatusToggle).toHaveBeenCalledTimes(1);
    expect(p.onSave).toHaveBeenCalledTimes(1);
  });

  it("offers a secondary Enable for a disabled saved form", () => {
    render(<FormEditorFieldsBody {...props({ form: savedForm("disabled") })} />);
    expect(screen.getByRole("button", { name: "Enable" }).className).toBe("btn-secondary");
  });

  it("shows only Create form for a new form with no saved definition", () => {
    render(<FormEditorFieldsBody {...props({ isNew: true, form: null })} />);
    expect(screen.queryByRole("button", { name: "Copy HTML embed" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Disable" })).toBeNull();
    expect(screen.getByRole("button", { name: "Create form" })).not.toBeNull();
  });

  it("hides the status toggle for a new form even when a definition is present", () => {
    render(<FormEditorFieldsBody {...props({ isNew: true })} />);
    expect(screen.queryByRole("button", { name: "Disable" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy HTML embed" })).not.toBeNull();
  });

  it("shows the copy feedback as a status message", () => {
    render(<FormEditorFieldsBody {...props({ copyFeedback: "Copied" })} />);
    expect(screen.getByRole("status").textContent).toBe("Copied");
  });

  it("disables the status toggle and save while saving", () => {
    render(<FormEditorFieldsBody {...props({ saving: true })} />);
    expect((screen.getByRole("button", { name: "Disable" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('collection provider controls', () => {
  it('switches collection without replacing native fields or HTML', () => {
    const onProviderChange = vi.fn();
    const p = props({ onProviderChange });
    render(<FormEditorFieldsBody {...p} />);
    fireEvent.change(screen.getByLabelText('Where answers go'), { target: { value: 'formspree' } });
    expect(onProviderChange).toHaveBeenCalledWith({ id: 'formspree', config: {} });
    expect(p.onFieldsChange).not.toHaveBeenCalled();
    expect(p.onHtmlChange).not.toHaveBeenCalled();
  });
  it('shows the public destination and vendor guarantees without claiming built-in spam protection', () => {
    const onProviderChange = vi.fn();
    render(<FormEditorFieldsBody {...props({ provider: { id: 'formspree', config: { endpoint: 'https://formspree.io/f/old' } }, onProviderChange })} />);
    expect((screen.getByLabelText('Public form endpoint') as HTMLInputElement).value).toBe('https://formspree.io/f/old');
    fireEvent.change(screen.getByLabelText('Public form endpoint'), { target: { value: 'https://formspree.io/f/new' } });
    expect(onProviderChange).toHaveBeenCalledWith({ id: 'formspree', config: { endpoint: 'https://formspree.io/f/new' } });
    expect(screen.getByText(/Answers go directly to your Formspree account/)).not.toBeNull();
    expect(screen.getByText(/Republish every static page/)).not.toBeNull();
    expect(screen.queryByText('Basic spam protection is on.')).toBeNull();
  });
});

it('renders a dummy fourth provider and its configuration from discovery alone', () => {
  const onProviderChange = vi.fn();
  const dummy = { id: 'fourth', label: 'Fourth collection', fields: [{ key: 'destination', label: 'Public destination', type: 'text' as const }], answers: 'Answers go to the fourth service.', validation: 'Fourth service checks.', frameOrigins: [], available: true };
  const p = props({ providers: [...providers, { ...dummy, id: 'third', label: 'Third collection' }, dummy], provider: { id: 'fourth', config: { destination: 'old', retained: 'value' } }, onProviderChange });
  render(<FormEditorFieldsBody {...p} />);
  expect(screen.getByRole('option', { name: 'Fourth collection' })).not.toBeNull();
  expect(screen.getByText(dummy.answers)).not.toBeNull();
  fireEvent.change(screen.getByLabelText('Public destination'), { target: { value: 'new' } });
  expect(onProviderChange).toHaveBeenCalledWith({ id: 'fourth', config: { destination: 'new', retained: 'value' } });
  expect(p.onFieldsChange).not.toHaveBeenCalled();
  expect(p.onHtmlChange).not.toHaveBeenCalled();
});
it('preserves an unavailable stored choice and shows a plain settings message', () => {
  const onProviderChange = vi.fn();
  render(<FormEditorFieldsBody {...props({ providers: [], provider: { id: 'missing', config: { url: 'kept' } }, providersError: 'Form provider settings are unavailable. Try opening this editor again.', onProviderChange })} />);
  expect((screen.getByLabelText('Where answers go') as HTMLSelectElement).value).toBe('missing');
  expect(screen.getByText('Form provider settings are unavailable. Try opening this editor again.')).not.toBeNull();
  expect(onProviderChange).not.toHaveBeenCalled();
});

const STORED_PROVIDER_OFF = "This form can't collect answers because its form provider is off or failing. Enable its plugin in Plugins, or choose another form provider. Your saved selection is kept, and other changes still save.";

it('says plainly that a stored provider which is off stops answers, and how to fix it', () => {
  render(<FormEditorFieldsBody {...props({ providers, provider: { id: 'retired_plugin', config: {} } })} />);
  expect(screen.getByText(STORED_PROVIDER_OFF)).not.toBeNull();
});

it('shows provider loading until discovery settles without exposing a stored identifier or failure', () => {
  const p = props({ providers: undefined, provider: { id: 'google_forms', config: { url: 'kept' } } });
  const { rerender } = render(<FormEditorFieldsBody {...p} />);
  expect(screen.getByRole('status').textContent).toBe('Loading form providers…');
  expect(screen.queryByText(STORED_PROVIDER_OFF)).toBeNull();
  expect(screen.queryByRole('option', { name: 'google_forms' })).toBeNull();
  rerender(<FormEditorFieldsBody {...p} providers={[{ ...providers[0]!, id: 'google_forms', label: 'Google Forms' }]} />);
  expect(screen.queryByText('Loading form providers…')).toBeNull();
  expect(screen.getByRole('option', { name: 'Google Forms' })).not.toBeNull();
  expect((screen.getByLabelText('Where answers go') as HTMLSelectElement).value).toBe('google_forms');
});

it('prefers the discovered refusal reason over generic guidance for a configured but unavailable provider', () => {
  const offline = { ...providers[1]!, available: false, message: 'Connect the workspace account before using this endpoint.' };
  const p = props({ provider: { id: 'formspree', config: { endpoint: 'https://example.test/forms/3' } }, providers: [providers[0]!, offline] });
  const { rerender } = render(<FormEditorFieldsBody {...p} />);
  expect(screen.getByRole('combobox', { name: 'Where answers go' })).toHaveValue('formspree');
  expect(screen.getByRole('option', { name: 'Formspree' })).toBeDisabled();
  expect(screen.getByText('Connect the workspace account before using this endpoint.')).toBeVisible();
  expect(screen.queryByLabelText('Public form endpoint')).toBeNull();
  rerender(<FormEditorFieldsBody {...p} providers={[providers[0]!, { ...providers[1]!, available: false }]} />);
  expect(screen.getByText(STORED_PROVIDER_OFF)).toBeVisible();
});

it('shows a configuration field\'s own help text and an empty value for an unset key, and stays inert without a change handler', () => {
  const hinted = { ...providers[1]!, fields: [{ key: 'endpoint', label: 'Public form endpoint', type: 'url' as const, helpText: 'Paste the endpoint from your vendor dashboard.' }] };
  const p = props({ providers: [providers[0]!, hinted], provider: { id: 'formspree', config: {} }, onProviderChange: undefined });
  render(<FormEditorFieldsBody {...p} />);
  const endpoint = screen.getByLabelText('Public form endpoint') as HTMLInputElement;
  expect(endpoint.value).toBe('');
  expect(screen.getByText('Paste the endpoint from your vendor dashboard.')).not.toBeNull();
  fireEvent.change(endpoint, { target: { value: 'https://formspree.io/f/x' } });
  fireEvent.change(screen.getByLabelText('Where answers go'), { target: { value: 'builtin' } });
  expect(p.onFieldsChange).not.toHaveBeenCalled();
  expect(endpoint.value).toBe('');
});
