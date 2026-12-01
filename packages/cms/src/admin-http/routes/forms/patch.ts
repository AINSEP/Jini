import type { FieldDescriptor, FormAuthoring, NotifyConfig } from "../../../forms/index.js";
import type { FormsUpdatePatch } from "./update.js";

/** Picks the recognized field-patch keys out of the PUT body; an empty result means "no field patch". */
export function buildFormPatch({ body }: { body: Record<string, unknown> }, _optional = {}): FormsUpdatePatch {
  const patch: FormsUpdatePatch = {};
  if (typeof body.name === "string") patch.name = body.name;
  if (Array.isArray(body.fields)) patch.fields = body.fields as FieldDescriptor[];
  if (body.notify !== undefined) patch.notify = body.notify as NotifyConfig;
  if (body.provider !== undefined) patch.provider = body.provider as FormAuthoring["provider"];
  return patch;
}

