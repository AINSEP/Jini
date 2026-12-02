import { TRANSLATION_CHECK_COPY } from '../text/translation-check-copy.js';

export interface TranslationCliOptions {
  root: string;
  patterns: string[];
  locales?: string[];
  locale: string;
  allowlist?: string;
  english?: string;
  hashes?: string;
  loader?: string;
  help: boolean;
}

const FLAGS = ['--root', '--glob', '--locales', '--locale', '--allowlist', '--english', '--hashes', '--loader'];
export const TRANSLATION_CHECK_USAGE = 'jini-i18n-check [--root DIR] [--glob PATTERN] [--locales es,fr]\n'
  + '  [--allowlist FILE.json] [--english FILE.json] [--hashes FILE.json]\n'
  + '  [--loader FILE.mjs] [--locale en] [--help]';

function parseLocaleList({ value }: { value: string }): string[] {
  const locales = value.split(',');
  if (locales.some((locale) => !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(locale))) throw new Error('invalid-locales');
  return locales;
}

function parseReportLocale({ value }: { value: string }): string {
  if (!Object.hasOwn(TRANSLATION_CHECK_COPY, value)) throw new Error(`unsupported-report-locale: ${value}`);
  return value;
}

function setOption({ options, flag, value }: { options: TranslationCliOptions; flag: string; value: string }): void {
  switch (flag) {
    case '--root': options.root = value; break;
    case '--glob': options.patterns.push(value); break;
    case '--locales': options.locales = parseLocaleList({ value }); break;
    case '--locale': options.locale = parseReportLocale({ value }); break;
    case '--allowlist': options.allowlist = value; break;
    case '--english': options.english = value; break;
    case '--hashes': options.hashes = value; break;
    case '--loader': options.loader = value; break;
  }
}

export function parseTranslationCheckArgs({ argv }: { argv: readonly string[] }): TranslationCliOptions {
  const options: TranslationCliOptions = { root: '.', patterns: [], locale: 'en', help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!;
    if (flag === '--help') { options.help = true; continue; }
    if (!FLAGS.includes(flag)) throw new Error(`unknown-option: ${flag}`);
    const value = argv[++index];
    if (!value || value.startsWith('--')) throw new Error(`option-value-required: ${flag}`);
    setOption({ options, flag, value });
  }
  if (!options.patterns.length) options.patterns.push('**/*-i18n.ts');
  return options;
}
