import { checkTranslations } from '../text/translation-check.js';
import { formatTranslationReport } from '../text/translation-check-report.js';
import { TRANSLATION_CHECK_COPY } from '../text/translation-check-copy.js';
import type { TranslationCheckOptions } from '../text/translation-check-types.js';
import { exportedCatalogs, allowlistValue, catalogValue, recordValue, stringMapValue, manifestValue } from './i18n-check-catalogs.js';
import { parseTranslationCheckArgs, TRANSLATION_CHECK_USAGE, type TranslationCliOptions } from './i18n-check-options.js';

export interface TranslationCheckPorts {
  findFiles(required: { root: string; patterns: readonly string[] }): Promise<readonly string[]>;
  loadModule(required: { root: string; file: string; loader?: string }): Promise<Record<string, unknown>>;
  readJson(required: { root: string; file: string }): Promise<unknown>;
  write(required: { text: string }): void;
}

interface Policy {
  allowSameAsEnglish: Readonly<Record<string, readonly string[]>>;
  english: unknown;
  hashes: unknown;
}

async function readPolicy({ options, ports }: { options: TranslationCliOptions; ports: TranslationCheckPorts }): Promise<Policy> {
  const read = async ({ file }: { file: string | undefined }): Promise<unknown> => file === undefined ? undefined : ports.readJson({ root: options.root, file });
  const allowSameAsEnglish = allowlistValue({ value: options.allowlist === undefined ? {} : await read({ file: options.allowlist }) });
  if (allowSameAsEnglish === undefined) throw new Error('invalid-allowlist');
  const english = await read({ file: options.english });
  const hashes = await read({ file: options.hashes });
  if (options.english !== undefined && !recordValue({ value: english })) throw new Error('invalid-english-manifest');
  if (options.hashes !== undefined && !recordValue({ value: hashes })) throw new Error('invalid-hash-manifest');
  return { allowSameAsEnglish, english, hashes };
}

async function checkFile(
  { file, options, ports, policy }: { file: string; options: TranslationCliOptions; ports: TranslationCheckPorts; policy: Policy },
): Promise<number> {
  const module = await ports.loadModule({ root: options.root, file, ...(options.loader === undefined ? {} : { loader: options.loader }) });
  const catalogs = exportedCatalogs({ module });
  if (!catalogs.length) throw new Error('no-catalog');
  let status = 0;
  for (const entry of catalogs) {
    const id = `${file}#${entry.name}`;
    const english = manifestValue({ manifest: policy.english, id, parse: stringMapValue });
    const sourceHashes = manifestValue({ manifest: policy.hashes, id, parse: catalogValue });
    const checkOptions: TranslationCheckOptions = {
      allowSameAsEnglish: policy.allowSameAsEnglish,
      ...(options.locales === undefined ? {} : { locales: options.locales }),
      ...(sourceHashes === undefined ? {} : { sourceHashes }),
    };
    const input = { catalogs: entry.catalogs, ...(english === undefined ? {} : { english }) };
    const report = checkTranslations(input, checkOptions);
    ports.write({ text: `${id}\n${formatTranslationReport({ report }, { locale: options.locale })}` });
    if (report.issues.length) status = 1;
  }
  return status;
}

function writeError({ ports, error, locale, file }: { ports: TranslationCheckPorts; error: unknown; locale: string; file?: string }): void {
  const label = TRANSLATION_CHECK_COPY[locale]!.error;
  const message = error instanceof Error ? error.message : String(error);
  ports.write({ text: `${label}: ${file === undefined ? '' : `${file}: `}${message}` });
}

/** Shell-free orchestration. All IO is supplied by the executable or a host's own tooling. */
export async function runTranslationCheckCli({ argv, ports }: { argv: readonly string[]; ports: TranslationCheckPorts }): Promise<number> {
  let locale = 'en';
  try {
    const options = parseTranslationCheckArgs({ argv });
    locale = options.locale;
    if (options.help) { ports.write({ text: TRANSLATION_CHECK_USAGE }); return 0; }
    const policy = await readPolicy({ options, ports });
    const files = [...new Set(await ports.findFiles({ root: options.root, patterns: options.patterns }))].sort();
    if (!files.length) throw new Error('no-matching-files');
    let status = 0;
    for (const file of files) {
      try { status = Math.max(status, await checkFile({ file, options, ports, policy })); }
      catch (error) { writeError({ ports, error, locale, file }); status = 2; }
    }
    return status;
  } catch (error) {
    writeError({ ports, error, locale });
    return 2;
  }
}
