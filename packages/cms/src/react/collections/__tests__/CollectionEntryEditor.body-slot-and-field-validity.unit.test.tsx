// @vitest-environment jsdom
import { useState } from "react";
import { fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CollectionEntryEditor, type CollectionEntryEditorProps, type CollectionEntryViewController } from "../CollectionEntryEditor.js";
import { EntryFieldsSection } from "../CollectionEntryEditor.fields.js";

it("keeps the body opaque, gates invalid JSON and renders taxonomy only for saved entries", () => {
  const BodyEditor = vi.fn(({ editor }: { editor: { opaque: string } }) => <div>{editor.opaque}</div>);
  const EntryTerms = vi.fn((_props: { contentType: string; contentId: string }) => <div>taxonomy</div>);
  const editor = { opaque: "body slot" };
  const props: CollectionEntryEditorProps<typeof editor> = {
    contentTypeKey: "catalog", entryId: null, BodyEditor, EntryTerms, ServerLabel: ({ value }) => <span>{value}</span>, entryListHref: ({ contentTypeKey }) => `/entries/${contentTypeKey}`, readStoredField: () => ({ saved: true }),
    useCollectionEntryEditorHook: ({ entryId }) => {
      const [invalid, setInvalid] = useState(false);
      return { contentType: { label: "Catalog", fields: [{ name: "metadata", kind: "json", required: false, queryable: false }] }, entry: entryId ? { id: entryId, slug: "saved", status: "draft" } : null, title: "", setTitle: vi.fn(), slug: "", setSlug: vi.fn(), extFields: {}, setExtFields: vi.fn(), message: null, error: null, loadError: null, loaded: true, saving: false, busy: invalid, editor, save: vi.fn(), toggleLifecycle: vi.fn(), setFieldValidity: (_name, valid) => setInvalid(!valid), t: ({ key }) => key };
    },
    useJsonFieldControlHook: ({ value, fieldName, setFieldValidity }) => ({ text: JSON.stringify(value), parseError: false, handleTextChange: ({ nextText }) => setFieldValidity(fieldName, nextText !== "{") }),
  };
  const view = render(<CollectionEntryEditor {...props} />);
  expect(view.getByText("body slot")).toBeTruthy();
  expect(BodyEditor.mock.calls[0]?.[0].editor).toBe(editor);
  expect(EntryTerms).not.toHaveBeenCalled();
  expect(view.getByLabelText("metadata").textContent).toBe('{"saved":true}');
  fireEvent.change(view.getByLabelText("metadata"), { target: { value: "{" } });
  expect(view.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  view.rerender(<CollectionEntryEditor {...props} entryId="saved" />);
  expect(EntryTerms.mock.calls[0]?.[0]).toEqual({ contentType: "catalog", contentId: "saved" });
  expect(view.getByRole("link").getAttribute("href")).toBe("/entries/catalog");
});

it("edits schema fields with their native value types and invokes the action for the current publish state", () => {
  const save = vi.fn();
  const toggleLifecycle = vi.fn();
  let savedFields: Record<string, unknown> = {};
  const storedFields: Record<string, unknown> = { quantity: 7, weight: 1.25, listed: false, supplier: "source-5", shipsAt: "2026-01-02T12:45" };
  const props: CollectionEntryEditorProps<string> = {
    contentTypeKey: "catalog", entryId: "entry-5", BodyEditor: ({ editor }) => <p>{editor}</p>, EntryTerms: () => <p>Terms</p>,
    ServerLabel: ({ value }) => <span>{value}</span>, entryListHref: ({ contentTypeKey }) => "/collections/" + contentTypeKey,
    readStoredField: ({ name }) => storedFields[name],
    useJsonFieldControlHook: () => { throw new Error("no JSON fields in this schema"); },
    useCollectionEntryEditorHook: ({ entryId }) => {
      const [extFields, setExtFields] = useState<Record<string, unknown>>({});
      return { contentType: { label: "Catalog", fields: [
        { name: "quantity", kind: "integer", required: true, queryable: false },
        { name: "weight", kind: "real", required: false, queryable: false },
        { name: "listed", kind: "boolean", required: false, queryable: false },
        { name: "supplier", kind: "relation", required: false, queryable: false },
        { name: "shipsAt", kind: "datetime", required: false, queryable: false },
      ] }, entry: { id: entryId ?? "entry-5", slug: "fixed-slug", status: entryId === "entry-5" ? "published" : "draft" },
        title: "Stationery", setTitle: vi.fn(), slug: "", setSlug: vi.fn(), extFields, setExtFields, message: null, error: null, loadError: null,
        loaded: true, saving: false, busy: false, editor: "Entry body", save: () => { savedFields = extFields; save(); },
        toggleLifecycle, setFieldValidity: vi.fn(), t: ({ key }) => key };
    },
  };
  const view = render(<CollectionEntryEditor {...props} />);
  const quantity = view.getByLabelText("quantity *");
  const weight = view.getByLabelText("weight");
  const listed = view.getByRole("checkbox", { name: "listed" });
  expect(quantity).toHaveValue(7);
  expect(quantity).toHaveAttribute("step", "1");
  expect(weight).toHaveValue(1.25);
  expect(listed).not.toBeChecked();
  expect(view.getByLabelText("shipsAt")).toHaveValue("2026-01-02T12:45");
  fireEvent.change(quantity, { target: { value: "" } });
  fireEvent.change(weight, { target: { value: "2.75" } });
  fireEvent.click(listed);
  fireEvent.change(view.getByLabelText("supplier"), { target: { value: "source-9" } });
  fireEvent.change(view.getByLabelText("shipsAt"), { target: { value: "2026-01-03T09:15" } });
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  expect(save).toHaveBeenCalledExactlyOnceWith();
  expect(savedFields).toStrictEqual({ quantity: undefined, weight: 2.75, listed: true, supplier: "source-9", shipsAt: "2026-01-03T09:15" });
  expect(view.queryByRole("button", { name: "Publish" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Unpublish" }));
  view.rerender(<CollectionEntryEditor {...props} entryId="draft-6" />);
  expect(view.queryByRole("button", { name: "Unpublish" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Publish" }));
  expect(toggleLifecycle.mock.calls).toEqual([[{ op: "unpublish" }], [{ op: "publish" }]]);
});

it("keeps a cleared optional numeric input blank even when an older value is stored", () => {
  function Fields() {
    const [extFields, setExtFields] = useState<Record<string, unknown>>({});
    return <EntryFieldsSection fields={[{ name: "quantity", kind: "integer", required: false, queryable: false }]}
      readStoredField={() => 7} entry={{ fieldsJson: { quantity: 7 } }} extFields={extFields}
      useJsonFieldControlHook={() => { throw new Error("no JSON fields in this schema"); }}
      onFieldChange={(name, value) => setExtFields(fields => ({ ...fields, [name]: value }))}
      setFieldValidity={() => {}} t={({ key }) => key}
    />;
  }
  const view = render(<Fields />);
  const quantity = view.getByRole("spinbutton", { name: "quantity" });
  expect(quantity).toHaveValue(7);
  fireEvent.change(quantity, { target: { value: "" } });
  expect(quantity).toHaveValue(null);
});

function editorProps({ overrides = {} }: { overrides?: Partial<CollectionEntryViewController<string>> }): CollectionEntryEditorProps<string> {
  return {
    contentTypeKey: 'catalog', entryId: null, BodyEditor: ({ editor }) => <p>{editor}</p>, EntryTerms: () => <p>Terms</p>,
    ServerLabel: ({ value }) => <span>{value}</span>, entryListHref: () => '/catalog', readStoredField: () => undefined,
    useJsonFieldControlHook: () => { throw new Error('no JSON fields'); },
    useCollectionEntryEditorHook: () => {
      const [title, setTitle] = useState('Original title');
      const [slug, setSlug] = useState('original-slug');
      const [extFields, setExtFields] = useState<Record<string, unknown>>({});
      return { contentType: { label: 'Catalog', fields: [] }, entry: null, title, setTitle, slug, setSlug, extFields, setExtFields,
        message: null, error: null, loadError: null, loaded: true, saving: false, busy: false, editor: 'Body',
        save: () => {}, toggleLifecycle: () => {}, setFieldValidity: () => {}, t: ({ key }) => key, ...overrides };
    },
  };
}

it('shows translated saving feedback and blocks duplicate saves until the save finishes', () => {
  const save = vi.fn();
  const t = ({ key }: { key: string }) => `fr:${key}`;
  const view = render(<CollectionEntryEditor {...editorProps({ overrides: { saving: true, busy: true, save, t } })} />);
  const saving = view.getByRole('button', { name: 'fr:Saving…' });
  expect(saving.textContent).toBe('fr:Saving…');
  expect(saving.hasAttribute('disabled')).toBe(true);
  fireEvent.click(saving);
  expect(save.mock.calls).toEqual([]);

  view.rerender(<CollectionEntryEditor {...editorProps({ overrides: { saving: false, busy: false, save, t } })} />);
  expect(view.queryByRole('button', { name: 'fr:Saving…' })).toBeNull();
  const ready = view.getByRole('button', { name: 'fr:Save' });
  expect(ready.hasAttribute('disabled')).toBe(false);
  fireEvent.click(ready);
  expect(save.mock.calls).toEqual([[]]);
});

it('keeps title and slug edits in the new-entry controls and shows save feedback', () => {
  const props = editorProps({ overrides: { message: 'Draft saved', error: 'Could not publish' } });
  const view = render(<CollectionEntryEditor {...props} />);
  fireEvent.change(view.getByLabelText('Entry title'), { target: { value: 'Edited title' } });
  fireEvent.change(view.getByLabelText('Entry slug'), { target: { value: 'edited-slug' } });
  expect(view.getByLabelText('Entry title')).toHaveValue('Edited title');
  expect(view.getByLabelText('Entry slug')).toHaveValue('edited-slug');
  expect(view.getByText('Draft saved').className).toBe('save-ok');
  expect(view.getByText('Could not publish').className).toBe('save-error');
  expect(view.queryByText('Fields')).toBeNull();
});

it.each([
  { name: 'load failure', overrides: { loadError: 'Access denied' }, entryId: null, message: 'Access denied' },
  { name: 'pending load', overrides: { loaded: false }, entryId: null, message: 'Loading entry…' },
  { name: 'pending content type', overrides: { contentType: undefined }, entryId: null, message: 'Loading entry…' },
  { name: 'unknown content type', overrides: { contentType: null }, entryId: null, message: 'Unknown content type "catalog".' },
  { name: 'missing saved entry', overrides: {}, entryId: 'missing', message: 'Entry not found.' },
])('renders $name before exposing editable controls', ({ overrides, entryId, message }) => {
  const view = render(<CollectionEntryEditor {...editorProps({ overrides })} entryId={entryId} />);
  expect(view.getByText(message).textContent).toBe(message);
  expect(view.queryByRole('button', { name: 'Save' })).toBeNull();
});

it('renders non-string stored text as empty and prefers an explicit draft field over storage', () => {
  const readStoredField = vi.fn(() => 42);
  const view = render(<EntryFieldsSection fields={[
    { name: 'title', kind: 'text', required: false, queryable: false },
    { name: 'summary', kind: 'text', required: false, queryable: false },
  ]} entry={null} extFields={{ summary: 'New summary' }} readStoredField={readStoredField}
    useJsonFieldControlHook={() => { throw new Error('no JSON fields'); }} onFieldChange={() => {}}
    setFieldValidity={() => {}} t={({ key }) => key} />);
  expect(view.getByLabelText('title')).toHaveValue('');
  expect(view.getByLabelText('summary')).toHaveValue('New summary');
  expect(readStoredField).toHaveBeenCalledExactlyOnceWith({ fieldsJson: undefined, name: 'title' });
});
