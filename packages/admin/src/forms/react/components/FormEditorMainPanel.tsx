import type { useWiredFormEditor } from "../hooks/use-form-editor.hooks.js";
import { FormEditorFieldsBody } from "./FormEditorFieldsBody.js";
import { FormSubmissions } from "./FormSubmissions.js";

/** One panel owns the shared fields mapping; submissions mount only on their existing-form tab. */
export function FormEditorMainPanel({ editor, formId }: {
  editor: ReturnType<typeof useWiredFormEditor>;
  formId: string;
}) {
  const { isNew, tab, t, answerColumns, provider, setProvider, providers, providersError,
    mode, onModeChange, html, setHtml, copyEmbed, copyFeedback, form, name, setName, slug, setSlug,
    fields, setFields, saving, existingFieldIds, handleSave, handleStatusToggle } = editor;
  return (
    <div className="jini-form-editor-panel"
      role={isNew ? undefined : "tabpanel"}
      id={isNew ? undefined : `form-panel-${tab}`}
      aria-labelledby={isNew ? undefined : `form-tab-${tab}`}
    >
      {isNew || tab === "fields" ? (
        <FormEditorFieldsBody
          mode={mode} onModeChange={onModeChange} html={html} onHtmlChange={setHtml} onCopyEmbed={copyEmbed} copyFeedback={copyFeedback}
          provider={provider} onProviderChange={setProvider} providers={providers} providersError={providersError}
          name={name}
          onNameChange={setName}
          slug={slug}
          onSlugChange={setSlug}
          isNew={isNew}
          fields={fields}
          existingFieldIds={existingFieldIds}
          onFieldsChange={setFields}
          form={form}
          saving={saving}
          onStatusToggle={handleStatusToggle}
          onSave={handleSave}
          t={t}
        />
      ) : <FormSubmissions formId={formId} t={t} answerColumns={answerColumns} />}
    </div>
  );
}
