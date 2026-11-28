// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CollectionEntryEditor, type CollectionEntryEditorProps } from "../CollectionEntryEditor.js";

afterEach(cleanup);

it("BUG J-B49: clearing a saved optional number leaves the editor field empty", () => {
  const props: CollectionEntryEditorProps<null> = {
    contentTypeKey: "catalog", entryId: "saved", BodyEditor: () => null, EntryTerms: () => null,
    ServerLabel: ({ value }) => <span>{value}</span>, entryListHref: () => "/entries/catalog",
    readStoredField: ({ fieldsJson, name }) => (fieldsJson as Record<string, unknown> | undefined)?.[name],
    useCollectionEntryEditorHook: () => {
      const [extFields, setExtFields] = useState<Record<string, unknown>>({});
      return {
        contentType: { label: "Catalog", fields: [{ name: "count", kind: "integer", required: false, queryable: false }] },
        entry: { id: "saved", slug: "item", status: "draft", fieldsJson: { count: 7 } }, title: "Item", setTitle: vi.fn(),
        slug: "item", setSlug: vi.fn(), extFields, setExtFields, message: null, error: null, loadError: null,
        loaded: true, saving: false, busy: false, editor: null, save: vi.fn(), toggleLifecycle: vi.fn(),
        setFieldValidity: vi.fn(), t: ({ key }) => key,
      };
    },
    useJsonFieldControlHook: () => { throw new Error("unexpected JSON field"); },
  };
  const view = render(<CollectionEntryEditor {...props} />);
  const input = view.getByRole("spinbutton", { name: "count" }) as HTMLInputElement;
  expect(input.value).toBe("7");

  fireEvent.change(input, { target: { value: "" } });

  expect(input.value).toBe("");
});
