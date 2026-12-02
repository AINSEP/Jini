import { isNonArrayRecord } from '@jini-ai/core/records';
import { descriptorHttpsUrl, MAX_DESCRIPTOR_HELP_LENGTH, parseDescriptorField, RESERVED_CREDENTIAL_FIELDS } from '../../core/descriptor-fields.js';

/**
 * @file The saved-credential form a git-host plugin declares for its host, under `credential` in its
 * `jini-source-control.json` entry (`./provider-registry.ts`): what a person is asked for on the
 * admin Source Control page, the scope guidance shown beside it and where to create the token. Data
 * only, so the admin renders a host's form without core naming the host. Field names are the keys
 * of the saved connection (`token`, and e.g. `username` for a host that authenticates the pair).
 *
 * Mirrors the deploy target credential block (the host's deploy-target registry's
 * `parseCredentialSpec`) minus its vendor-id and account-label parts, which have no use here.
 */

export interface SourceControlCredentialField {
  readonly name: string;
  readonly label: string;
  readonly required: boolean;
  /** Never echoed back once saved; the form renders it as a password input. */
  readonly secret?: true;
}

export interface SourceControlCredentialForm {
  /** Person-facing guidance shown beside the form (which token, which scopes). */
  readonly help?: string;
  /** Where to create the token (https). */
  readonly tokenPageUrl?: string;
  /** Which field holds the token; always a declared, secret field. */
  readonly tokenField: string;
  readonly fields: readonly SourceControlCredentialField[];
}

const MAX_FIELDS = 10;

/**
 * A provider's `credential` block (absent = none declared), or the reason it is invalid.
 *
 * @complexity O(f²) time and O(f) space in the declared field count (at most 10).
 */
export function parseSourceControlCredentialForm({ value, at }: { value: unknown; at: string }, _optional = {}): SourceControlCredentialForm | undefined | string {
  if (value === undefined) return undefined;
  const holder = { value };
  if (!isNonArrayRecord(holder)) return `${at} must be an object`;
  const details = parseFormDetails({ value: holder.value, at });
  if (typeof details === "string") return details;
  const parsed = parseFields({ fields: holder.value.fields, at });
  if (typeof parsed === "string") return parsed;
  const { tokenField = "token" } = holder.value;
  const token = parsed.find((field) => field.name === tokenField);
  if (token === undefined || token.secret !== true) return `${at}.tokenField must name a declared secret field`;
  return { ...details, tokenField: token.name, fields: parsed };
}

/** Validate optional form guidance before inspecting fields, preserving error precedence. @complexity O(1). */
function parseFormDetails({ value, at }: { value: Readonly<Record<string, unknown>>; at: string }, _options = {}): Pick<SourceControlCredentialForm, "help" | "tokenPageUrl"> | string {
  const { help, tokenPageUrl: rawTokenPageUrl } = value;
  if (help !== undefined && (typeof help !== "string" || help.length > MAX_DESCRIPTOR_HELP_LENGTH)) return `${at}.help must be a string of at most ${MAX_DESCRIPTOR_HELP_LENGTH} characters`;
  const tokenPageUrl = descriptorHttpsUrl({ value: rawTokenPageUrl });
  if (rawTokenPageUrl !== undefined && tokenPageUrl === undefined) return `${at}.tokenPageUrl must be an https URL`;
  return {
    ...(help !== undefined ? { help: help as string } : {}),
    ...(tokenPageUrl !== undefined ? { tokenPageUrl } : {}),
  };
}

/** Parse the bounded list in order; the first invalid or duplicate field wins. @complexity O(f²), f <= 10. */
function parseFields({ fields, at }: { fields: unknown; at: string }, _options = {}): SourceControlCredentialField[] | string {
  if (!Array.isArray(fields) || fields.length === 0 || fields.length > MAX_FIELDS) return `${at}.fields must be a list of 1 to ${MAX_FIELDS} fields`;
  const parsed: SourceControlCredentialField[] = [];
  for (const [index, entry] of fields.entries()) {
    const field = parseField({ entry, at: `${at}.fields[${index}]` });
    if (typeof field === "string") return field;
    if (parsed.some((seen) => seen.name === field.name)) return `${at}.fields[${index}].name '${field.name}' is declared twice`;
    parsed.push(field);
  }
  return parsed;
}

function parseField({ entry, at }: { entry: unknown; at: string }, _optional = {}): SourceControlCredentialField | string {
  const holder = { value: entry };
  if (!isNonArrayRecord(holder)) return `${at} must be an object`;
  return parseDescriptorField({ record: holder.value, at, reserved: RESERVED_CREDENTIAL_FIELDS });
}
