import type { ChangeEvent } from "react";
import type { AdminFormField, AdminFormNotify } from "../../models.js";
import type { FormEditorController } from "./use-form-editor.hooks.js";

type Route = NonNullable<AdminFormNotify["routes"]>[number];
type Condition = Route["when"]["rules"][number];
type InputEvent = ChangeEvent<HTMLInputElement>;
type SelectEvent = ChangeEvent<HTMLSelectElement>;
export const operators = { equals: "is", notEquals: "is not", empty: "is empty", notEmpty: "is not empty" };

function recipients(event: InputEvent) {
  const value = event.target.value;
  return value ? value.split(",") : [];
}

function conditionFor(field?: AdminFormField): Condition {
  return { field: field?.id ?? "", op: "equals", value: field?.options?.[0]?.value ?? "" };
}

function needsValue(op: Condition["op"]) {
  return op === "equals" || op === "notEquals";
}

function conditionView({ rule, fields, change }: {
  rule: Condition; fields: AdminFormField[]; change: (value: Condition) => void;
}) {
  const field = fields.find(item => item.id === rule.field);
  const options = field?.options ?? [];
  return {
    rule, fields, options,
    missing: !!rule.field && !field,
    showValue: needsValue(rule.op),
    unknownChoice: !options.some(option => option.value === rule.value),
    onField: (event: SelectEvent) => {
      const next = conditionFor(fields.find(item => item.id === event.target.value));
      change({ field: next.field, op: rule.op, value: needsValue(rule.op) ? next.value : "" });
    },
    onOp: (event: SelectEvent) => {
      const op = event.target.value as Condition["op"];
      const value = needsValue(rule.op) ? rule.value : conditionFor(field).value;
      change({ ...rule, op, value: needsValue(op) ? value : "" });
    },
    onValue: (event: SelectEvent | InputEvent) => change({ ...rule, value: event.target.value }),
  };
}

function routeView({ route, fields, change }: {
  route: Route; fields: AdminFormField[]; change: (value: Route) => void;
}) {
  const { rules } = route.when;
  const setRules = (next: Condition[]) => change({ ...route, when: { match: "all", rules: next } });
  return {
    addresses: route.recipients.join(","),
    onRecipients: (event: InputEvent) => change({ ...route, recipients: recipients(event) }),
    addCondition: () => setRules([...rules, conditionFor(fields[0])]),
    conditions: rules.map((rule, index) => ({
      ...conditionView({ rule, fields, change: next => setRules(rules.map((item, i) => i === index ? next : item)) }),
      remove: () => setRules(rules.filter((_, i) => i !== index)),
    })),
  };
}

/** HTML forms expose their answer names and choices in the same descriptors as submissions. */
export function useFormEmail({ editor }: { editor: FormEditorController }, _optional = {}) {
  const { notify, setNotify } = editor;
  const fields = editor.fields.filter(field => field.id);
  const routes = notify.routes ?? [];
  const setRoutes = (next: Route[]) => {
    if (!next.length && !editor.form?.notify.routes) {
      setNotify({ enabled: notify.enabled, recipients: notify.recipients });
      return;
    }
    setNotify({ ...notify, routes: next });
  };
  return {
    enabled: notify.enabled,
    addresses: notify.recipients.join(","),
    onEnabled: ({ checked }: { checked: boolean }) => setNotify({ ...notify, enabled: checked }),
    onRecipients: (event: InputEvent) => setNotify({ ...notify, recipients: recipients(event) }),
    addRule: () => setRoutes([...routes, { when: { match: "all", rules: [conditionFor(fields[0])] }, recipients: [] }]),
    routes: routes.map((route, index) => ({
      ...routeView({ route, fields, change: next => setRoutes(routes.map((item, i) => i === index ? next : item)) }),
      remove: () => setRoutes(routes.filter((_, i) => i !== index)),
    })),
  };
}
