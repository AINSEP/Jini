import type { FormTab } from '../../rules.js';
import type * as React from 'react';
import type { FormAnswerColumn } from '../../html-rules.js';
import { FormSubmissions } from "./FormSubmissions.js";
export function FormEditorMainPanel(props: {
  isNew: boolean;
  tab: FormTab;
  formId: string;
  fieldsBody: React.ReactNode;
  emailBody?: React.ReactNode;
  /** Translator closure — see `FormEditor()`'s own `t`. */
  t: (key: string) => string;
  answerColumns: FormAnswerColumn[];
}) {
  const { isNew, tab, formId, fieldsBody, t, answerColumns } = props;

  if (isNew) {
    return <div className="jini-form-editor-panel">{fieldsBody}</div>;
  }
  if (tab === "email") {
    return (
      <div className="jini-form-editor-panel" role="tabpanel" id="form-panel-email" aria-labelledby="form-tab-email">
        {props.emailBody}
      </div>
    );
  }
  if (tab === "fields") {
    return (
      <div className="jini-form-editor-panel" role="tabpanel" id="form-panel-fields" aria-labelledby="form-tab-fields">
        {fieldsBody}
      </div>
    );
  }
  return (
    <div className="jini-form-editor-panel" role="tabpanel" id="form-panel-submissions" aria-labelledby="form-tab-submissions">
      <FormSubmissions formId={formId} t={t} answerColumns={answerColumns} />
    </div>
  );
}

