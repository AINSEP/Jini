/**
 * @module provider-key-catalog
 * Turns a models.dev-shaped catalog into a CLI's provider table. The catalog says which variables a
 * provider has; how they combine comes from OpenCode's own provider loaders (read at 1.19.6), because
 * several of the listed names are alternatives or optional.
 */
import { isCatalogEnvName } from '@jini-ai/core/provider-keys';
import type { RuntimeProviderKey, RuntimeProviderKeyField } from '@jini-ai/core/contracts/agents';

/** The parts of a models.dev provider entry that matter for keys. */
export type ProviderCatalog = Readonly<Record<string, {
  readonly name?: string | undefined; readonly env?: readonly string[] | undefined; readonly doc?: string | undefined;
} | undefined>>;

interface ProviderShape {
  readonly fields: readonly RuntimeProviderKeyField[];
  readonly requiredOneOf?: readonly (readonly string[])[];
  /** Only where the shipped name or address is better than the catalog's. */
  readonly label?: string;
  readonly helpUrl?: string;
}

const field = (envName: string, label: string, secret: boolean, required: boolean, alsoReadFrom?: readonly string[]): RuntimeProviderKeyField =>
  ({ envName, label, secret, required, ...(alsoReadFrom ? { alsoReadFrom } : {}) });
const key = (envName: string, label = 'API key', alsoReadFrom?: readonly string[]) => field(envName, label, true, true, alsoReadFrom);
const setting = (envName: string, label: string, alsoReadFrom?: readonly string[]) => field(envName, label, false, true, alsoReadFrom);
const optionalSetting = (envName: string, label: string, alsoReadFrom?: readonly string[]) => field(envName, label, false, false, alsoReadFrom);
const CREDENTIALS_FILE = optionalSetting('GOOGLE_APPLICATION_CREDENTIALS', 'Service account file path');

const SHAPES: Readonly<Record<string, ProviderShape>> = {
  'amazon-bedrock': {
    fields: [
      field('AWS_BEARER_TOKEN_BEDROCK', 'Bedrock API key', true, false), field('AWS_ACCESS_KEY_ID', 'Access key ID', true, false),
      field('AWS_SECRET_ACCESS_KEY', 'Secret access key', true, false), optionalSetting('AWS_REGION', 'Region'),
    ],
    requiredOneOf: [['AWS_BEARER_TOKEN_BEDROCK'], ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']],
  },
  azure: { fields: [setting('AZURE_RESOURCE_NAME', 'Resource name'), key('AZURE_API_KEY')] },
  'azure-cognitive-services': { fields: [setting('AZURE_COGNITIVE_SERVICES_RESOURCE_NAME', 'Resource name'), key('AZURE_COGNITIVE_SERVICES_API_KEY')] },
  'cloudflare-ai-gateway': { fields: [
    setting('CLOUDFLARE_ACCOUNT_ID', 'Account ID'), setting('CLOUDFLARE_GATEWAY_ID', 'Gateway ID'),
    key('CLOUDFLARE_API_TOKEN', 'API token', ['CF_AIG_TOKEN']),
  ] },
  'cloudflare-workers-ai': { fields: [setting('CLOUDFLARE_ACCOUNT_ID', 'Account ID'), key('CLOUDFLARE_API_KEY')] },
  databricks: { fields: [setting('DATABRICKS_HOST', 'Workspace host'), key('DATABRICKS_TOKEN', 'Token')] },
  // OpenCode 1.19.6's own provider data lists GEMINI_API_KEY for `google`, but its Google SDK reads the
  // key from GOOGLE_GENERATIVE_AI_API_KEY only. GOOGLE_API_KEY is deliberately not mapped.
  google: { fields: [key('GOOGLE_GENERATIVE_AI_API_KEY', 'API key', ['GEMINI_API_KEY'])], label: 'Google Gemini', helpUrl: 'https://aistudio.google.com/apikey' },
  'google-vertex': { fields: [
    setting('GOOGLE_VERTEX_PROJECT', 'Project ID'), optionalSetting('GOOGLE_VERTEX_LOCATION', 'Location'), CREDENTIALS_FILE,
  ] },
  // This loader reads the GOOGLE_CLOUD_* names, not the GOOGLE_VERTEX_* ones the catalog lists.
  'google-vertex-anthropic': { fields: [
    setting('GOOGLE_CLOUD_PROJECT', 'Project ID', ['GOOGLE_VERTEX_PROJECT']),
    optionalSetting('GOOGLE_CLOUD_LOCATION', 'Location', ['GOOGLE_VERTEX_LOCATION']), CREDENTIALS_FILE,
  ] },
  infomaniak: { fields: [key('INFOMANIAK_API_KEY'), setting('INFOMANIAK_PRODUCT_ID', 'Product ID')] },
  neon: { fields: [setting('NEON_AI_GATEWAY_BASE_URL', 'Gateway base URL'), key('NEON_AI_GATEWAY_TOKEN', 'Token')] },
  'snowflake-cortex': { fields: [setting('SNOWFLAKE_ACCOUNT', 'Account'), key('SNOWFLAKE_CORTEX_PAT', 'Token', ['SNOWFLAKE_CORTEX_TOKEN'])] },
  watsonx: { fields: [key('WATSONX_AI_APIKEY'), setting('WATSONX_AI_PROJECT_ID', 'Project ID')] },
  zenifra: { fields: [key('ZENIFRA_AI_API_KEY', 'API key', ['ZENIFRA_AI_KEY'])] },
};

const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SECRET_NAME = /(?:KEY|TOKEN|SECRET|PAT|KEY_ID)$/;

/** A provider added after this file was written: one name is its key; several are each optional. */
function derivedShape(names: readonly string[]): ProviderShape {
  if (names.length === 1) return { fields: [key(names[0]!)] };
  return { fields: names.map(name => field(name, name, SECRET_NAME.test(name), false)) };
}

/** Downloaded text shown on a card: one bounded line. */
function line(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.replace(/\p{Cc}+/gu, ' ').trim().slice(0, 100) : '';
  return text || fallback;
}

function webAddress(value: unknown): string {
  return typeof value === 'string' && /^https?:\/\/\S{1,500}$/.test(value) ? value : '';
}

function shapeFor(id: string, listed: readonly string[]): ProviderShape | undefined {
  const known = Object.hasOwn(SHAPES, id) ? SHAPES[id] : undefined;
  if (known) return known;
  const names = [...new Set(listed)].filter(name => isCatalogEnvName({ name }));
  return names.length > 0 ? derivedShape(names) : undefined;
}

function entry(id: string, shape: ProviderShape, { name, doc }: NonNullable<ProviderCatalog[string]>): RuntimeProviderKey {
  const primary = shape.fields.find(item => item.secret) ?? shape.fields[0]!;
  const base = { providerId: id, envName: primary.envName, label: shape.label ?? line(name, id), helpUrl: shape.helpUrl ?? webAddress(doc) };
  const [only] = shape.fields;
  // A single secret keeps the original single-key form, so existing callers and saved keys read the same.
  if (shape.fields.length === 1 && only!.secret) return { ...base, ...(only!.alsoReadFrom ? { alsoReadFrom: only!.alsoReadFrom } : {}) };
  return { ...base, fields: shape.fields, ...(shape.requiredOneOf ? { requiredOneOf: shape.requiredOneOf } : {}) };
}

/** Every provider of the catalog that names at least one usable variable, sorted by id. */
export function providerKeysFromCatalog({ catalog }: { catalog: ProviderCatalog }): readonly RuntimeProviderKey[] {
  return Object.keys(catalog).filter(id => PROVIDER_ID.test(id)).sort().flatMap(id => {
    const provider = catalog[id];
    const shape = provider && shapeFor(id, Array.isArray(provider.env) ? provider.env : []);
    return shape ? [entry(id, shape, provider!)] : [];
  });
}
