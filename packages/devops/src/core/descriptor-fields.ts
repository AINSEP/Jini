export const DESCRIPTOR_FIELD_NAME = /^[a-z][A-Za-z0-9]{0,63}$/;
export const MAX_DESCRIPTOR_HELP_LENGTH = 500;
export const RESERVED_CREDENTIAL_FIELDS: ReadonlySet<string> = new Set(["providerId"]);

export function descriptorLabel({ value }: { value: unknown }, _optional = {}): string | undefined {
  return typeof value === "string" && value.trim() !== "" && value.length <= 100 ? value : undefined;
}

export function descriptorHttpsUrl({ value }: { value: unknown }, _optional = {}): string | undefined {
  if (typeof value !== "string" || value.length > 500) return undefined;
  try { return new URL(value).protocol === "https:" ? value : undefined; } catch { return undefined; }
}

export function isOptionalBoolean({ value }: { value: unknown }, _optional = {}): boolean {
  return value === undefined || typeof value === "boolean";
}

/** Validate the shared field shape before a caller interprets any domain-specific help. */
export function parseDescriptorField({ record, at, reserved }: {
  record: Readonly<Record<string, unknown>>; at: string; reserved: ReadonlySet<string>;
}, _optional = {}) {
  const { name, label: rawLabel, required, secret } = record;
  if (typeof name !== "string" || !DESCRIPTOR_FIELD_NAME.test(name)) return `${at}.name must be a camelCase identifier`;
  if (reserved.has(name)) return `${at}.name '${name}' is reserved`;
  const label = descriptorLabel({ value: rawLabel });
  if (label === undefined) return `${at}.label must be a non-empty string`;
  if (!isOptionalBoolean({ value: required })) return `${at}.required must be a boolean`;
  if (!isOptionalBoolean({ value: secret })) return `${at}.secret must be a boolean`;
  return { name, label, required: required === true, ...(secret === true ? { secret: true as const } : {}) };
}
