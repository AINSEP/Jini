import type { FormProviderDescription } from "@jini-ai/core/contracts/forms";
import { FormProviderSettings } from "./FormProviderSettings.js";
import type { AdminFormProviderSelection } from "../../../core/ports/forms.js";
import { useFormFieldsBodyView } from "../hooks/forms-view.hooks.js";
import type { AdminFormDefinition, AdminFormField } from '../../models.js';
import { agentHandle } from '@jini-ai/core/agent-handles';
import { FormEditorActions, FormEditorModeSwitch } from "./FormEditorFieldsBodyParts.js";
export interface FormEditorFieldsBodyProps {
  inTrash?: boolean | undefined;
  providers?: readonly FormProviderDescription[] | undefined;
  providersError?: string | null | undefined;
  provider?: AdminFormProviderSelection;
  onProviderChange?: (value: AdminFormProviderSelection) => void;
  name: string;
  onNameChange: (value: string) => void;
  slug: string;
  onSlugChange: (value: string) => void;
  isNew: boolean;
  fields: AdminFormField[];
  existingFieldIds: string[];
  onFieldsChange: (fields: AdminFormField[]) => void;
  form: AdminFormDefinition | null;
  /** The server's reason per refused field (`name`, `slug`) from the last save. */
  fieldErrors?: Readonly<Record<string, string>> | undefined;
  saving: boolean;
  onStatusToggle: () => void;
  onSave: () => void;
  /** Translator closure — see `FormEditor()`'s own `t`. */
  t: (key: string) => string;
  mode: "builder" | "html";
  onModeChange: (mode: "builder" | "html") => void;
  html: string;
  onHtmlChange: (html: string) => void;
  onCopyEmbed: () => void;
  copyFeedback: string | null;
  /** Dependency injection seam for tests; defaulted to the real hook. */
  useFormFieldsBodyViewHook?: typeof useFormFieldsBodyView;
}

function invalidProps({ field, errors }: { field: string; errors: Readonly<Record<string, string>> }) {
  return errors[field] ? { "aria-invalid": true, "aria-describedby": `form-${field}-error` } : {};
}

function FieldError({ field, errors }: { field: string; errors: Readonly<Record<string, string>> }) {
  return errors[field] ? <p id={`form-${field}-error`} className="notice error">{errors[field]}</p> : null;
}

/** Edit the existing form body and explicit collection destination without crossing their state boundaries.
 * @complexity O(f) render time/space for fields; event callbacks perform no direct I/O.
 * Provider settings come from the shared runtime description; no vendor choices live in this view. */
export function FormEditorFieldsBody({ useFormFieldsBodyViewHook = useFormFieldsBodyView, ...props }: FormEditorFieldsBodyProps) {
  const handlers = useFormFieldsBodyViewHook(props);
  const { name, slug, isNew, t, fieldErrors = {} } = props;

  return (
    <>
      <div className="field-group">
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="form-name">
              {t("Name")}
            </label>
            <input
              id="form-name"
              value={name}
              onChange={handlers.onName}
              {...invalidProps({ field: "name", errors: fieldErrors })}
              {...agentHandle({ handle: "form-editor-name" }, { role: "field", label: "This form's display name" })}
            />
            <FieldError field="name" errors={fieldErrors} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="form-slug">
              {t("Slug")}
            </label>
            <input
              id="form-slug"
              value={slug}
              disabled={!isNew}
              onChange={handlers.onSlug}
              {...invalidProps({ field: "slug", errors: fieldErrors })}
              {...agentHandle({ handle: "form-editor-slug" }, {
                role: "field",
                label: "This form's URL slug — only editable while creating a new form",
              })}
            />
            <FieldError field="slug" errors={fieldErrors} />
          </div>
        </div>
      </div>

      <FormProviderSettings {...props} />

      <div className="field-group">
        <FormEditorModeSwitch props={props} handlers={handlers} />
      </div>

      {(!props.provider || props.provider.id === "builtin") ? <div className="field-group">
        <p><strong>{t("Spam protection is on.")}</strong></p>
        <p className="muted">{t("Bots and repeat sends are blocked. By default a visitor can send a form up to 5 times a minute, and no sooner than 1 second after opening it.")}</p>
        <p className="muted">{t("Pages you export may be less protected. If you write your own embed code, keep the hidden fields from the copied HTML.")}</p>
      </div> : null}

      <FormEditorActions props={props} />
    </>
  );
}
