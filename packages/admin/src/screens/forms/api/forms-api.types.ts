/**
 * SPEC-010 Forms (Tier-1 sample plugin) — client-side types mirroring the host website's admin Forms HTTP routes
 * + api.spec.md §5. Response envelopes use `{ data: ... }` (Forms' own contract shape), unlike the
 * `{ menu: ... }`/`{ member: ... }`-style envelopes elsewhere in this file.
 */
export interface AdminFormField {
  id: string;
  label: string;
  type: import("../../../core/ports/forms.js").FormFieldType;
  options?: Array<{ value: string; label: string }>;
  required: boolean;
  maxLength?: number | null;
  className?: string;
  attributes?: Record<string, string>;
}

export interface AdminFormNotify {
  enabled: boolean;
  recipients: string[];
  routes?: NonNullable<import("@jini-ai/core/contracts/site/cms-forms").NotifyConfig["routes"]>;
}

export interface AdminFormDefinition {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
  fields: AdminFormField[];
  notify: AdminFormNotify;
  status: "active" | "disabled";
  createdAt: string;
  updatedAt: string;
  mode?: "builder" | "html";
  html?: string;
}
