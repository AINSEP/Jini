import { TRANSLATION_CHECK_COPY } from './translation-check-copy.js';
import { ownValue, type TranslationReport } from './translation-check-types.js';

/** Escape catalog content so multiline source copy cannot masquerade as extra report rows. */
export function formatTranslationReport(
  { report }: { report: TranslationReport },
  { locale = 'en' }: { locale?: string } = {},
): string {
  const copy = ownValue({ record: TRANSLATION_CHECK_COPY, key: locale }) ?? TRANSLATION_CHECK_COPY.en!;
  if (!report.issues.length) return `${copy.title}: ${copy.ok}`;
  const lines = report.issues.map((issue) => {
    const details = issue.expected ? ` ${JSON.stringify(issue.expected)} -> ${JSON.stringify(issue.actual)}` : '';
    return `${issue.locale} :: ${JSON.stringify(issue.key)} :: ${copy[issue.rule]}${details}`;
  });
  return [`${copy.title}: ${report.issues.length}`, ...lines].join('\n');
}
