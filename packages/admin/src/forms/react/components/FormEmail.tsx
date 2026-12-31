import { agentHandle } from "@jini-ai/core/agent-handles";
import { Switch } from "../../../react/kit.js";
import { operators, useFormEmail } from "../hooks/use-form-email.hooks.js";
import type { FormEditorController } from "../hooks/use-form-editor.hooks.js";

type RouteView = ReturnType<typeof useFormEmail>["routes"][number];
type RowProps = { base: string; t: FormEditorController["t"] };
type ConditionProps = RowProps & { condition: RouteView["conditions"][number] };

function ConditionValue({ condition, base, t }: ConditionProps) {
  const { rule, options, unknownChoice, showValue, onValue } = condition;
  if (!showValue) return null;
  const props = {
    id: `${base}-value`, value: rule.value, onChange: onValue,
    ...agentHandle({ handle: `${base}-value` }, { role: "field", label: t("Value") }),
  };
  return <div className="field">
    <label className="field-label" htmlFor={props.id}>{t("Value")}</label>
    {options.length ? <select {...props}>
      {unknownChoice ? <option value={rule.value}>{rule.value}</option> : null}
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select> : <input {...props} />}
  </div>;
}

function ConditionRow({ condition, base, t, canRemove }: ConditionProps & { canRemove: boolean }) {
  const { rule, fields, missing, onField, onOp } = condition;
  // The error sits under the whole row: inside its own cell it pushes the other controls out of line.
  return <><div className="field-row">
    <div className="field">
      <label className="field-label" htmlFor={`${base}-field`}>{t("Form field")}</label>
      <select id={`${base}-field`} value={rule.field} onChange={onField}
        aria-invalid={missing} aria-describedby={missing ? `${base}-error` : undefined}
        {...agentHandle({ handle: `${base}-field` }, { role: "field", label: t("Form field") })}>
        {missing || !rule.field ? <option value={rule.field}>{rule.field || t("Choose a field")}</option> : null}
        {fields.map(field => <option key={field.id} value={field.id}>{field.label || field.id}</option>)}
      </select>
    </div>
    <div className="field">
      <label className="field-label" htmlFor={`${base}-op`}>{t("Comparison")}</label>
      <select id={`${base}-op`} value={rule.op} onChange={onOp}
        {...agentHandle({ handle: `${base}-op` }, { role: "field", label: t("Comparison") })}>
        {Object.entries(operators).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
      </select>
    </div>
    <ConditionValue condition={condition} base={base} t={t} />
    {canRemove ? <div><button type="button" className="btn-secondary" onClick={condition.remove}
      {...agentHandle({ handle: `${base}-remove` }, { role: "button", label: t("Remove condition") })}>{t("Remove condition")}</button></div> : null}
  </div>
    {missing ? <p id={`${base}-error`} className="notice error">{t("This field was renamed or removed. Choose another field or remove the rule.")}</p> : null}
  </>;
}

function RuleCard({ route, base, t, number }: RowProps & { route: RouteView; number: number }) {
  return <section className="card field-group" aria-labelledby={`${base}-heading`}>
    <div className="editor-actions">
      <strong id={`${base}-heading`}>{t("Rule")} {number}</strong>
      <button type="button" className="btn-secondary" onClick={route.remove}
        {...agentHandle({ handle: `${base}-remove` }, { role: "button", label: t("Remove rule") })}>{t("Remove rule")}</button>
    </div>
    <strong>{t("When all conditions match")}</strong>
    {route.conditions.map((condition, index) => <ConditionRow key={index} base={`${base}-condition-${index + 1}`}
      condition={condition} canRemove={route.conditions.length > 1} t={t} />)}
    <div><button type="button" className="btn-secondary" onClick={route.addCondition}
      {...agentHandle({ handle: `${base}-add` }, { role: "button", label: t("Add condition") })}>{t("Add condition")}</button></div>
    <div className="field">
      <label className="field-label" htmlFor={`${base}-to`}>{t("Send to")}</label>
      <input id={`${base}-to`} inputMode="email" aria-describedby="form-email-help" value={route.addresses} onChange={route.onRecipients}
        {...agentHandle({ handle: `${base}-to` }, { role: "field", label: t("Send to") })} />
    </div>
  </section>;
}

export function FormEmail({ editor, useFormEmailHook = useFormEmail }: {
  editor: FormEditorController; useFormEmailHook?: typeof useFormEmail;
}) {
  const { t, saving, inTrash, handleSave, fieldErrors } = editor;
  const email = useFormEmailHook({ editor });
  const error = fieldErrors?.["notify.routes"] ?? fieldErrors?.["notify.recipients"] ?? fieldErrors?.notify;
  return <>
    <div className="field-group">
      <Switch label={t("Email me new answers")} checked={email.enabled} onCheckedChange={email.onEnabled}
        attrs={agentHandle({ handle: "form-email-enabled" }, { role: "field", label: t("Email me new answers") })} />
      <div className="field">
        <label className="field-label" htmlFor="form-email-defaults">{t("Default recipients")}</label>
        <input id="form-email-defaults" inputMode="email" aria-describedby="form-email-help" value={email.addresses} onChange={email.onRecipients}
          {...agentHandle({ handle: "form-email-defaults" }, { role: "field", label: t("Default recipients") })} />
        <p className="field-hint" id="form-email-help">{t("Separate email addresses with commas.")}</p>
      </div>
      <p className="field-hint">{t("Each matching rule gets the email, and the default recipients get it if no rule matches.")}</p>
      {error ? <p className="notice error" role="alert">{error}</p> : null}
    </div>
    {email.routes.map((route, index) => <RuleCard key={index} route={route} base={`form-email-rule-${index + 1}`} number={index + 1} t={t} />)}
    <div className="editor-actions form-actions">
      <button type="button" className="btn-secondary" onClick={email.addRule}
        {...agentHandle({ handle: "form-email-add" }, { role: "button", label: t("Add rule") })}>{t("Add rule")}</button>
      <button type="button" disabled={saving || inTrash} onClick={handleSave}
        {...agentHandle({ handle: "form-editor-save" }, { role: "button", label: t("Save") })}>{t("Save")}</button>
    </div>
  </>;
}
