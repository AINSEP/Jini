import { checkTranslations } from './translation-check.js';
import { formatTranslationReport } from './translation-check-report.js';
import { TRANSLATION_CHECK_COPY } from './translation-check-copy.js';
import type { TranslationCheckInput, TranslationCheckOptions } from './translation-check-types.js';

/** Inject Vitest's `it` so the production package never depends on a test runner. */
export function defineTranslationTest(
  { it, ...input }: TranslationCheckInput & { it: (name: string, test: () => void) => unknown },
  options: TranslationCheckOptions & { name?: string } = {},
): void {
  it(options.name ?? TRANSLATION_CHECK_COPY.en!.title, () => {
    const report = checkTranslations(input, options);
    if (report.issues.length) throw new Error(formatTranslationReport({ report }));
  });
}
