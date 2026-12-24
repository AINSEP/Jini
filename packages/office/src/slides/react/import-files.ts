import type { OfficeBridge, Translate } from './ports.js';

/** A coded error states its own message and codes; a raw exception gets the generic line. */
function importReason(error: unknown, t: Translate) {
  const { code, message, errorId, requestId } = (error ?? {}) as Record<string, unknown>;
  if (typeof code !== 'string' || !code || typeof message !== 'string') return t('The presentation could not be imported.');
  const codes = [code, errorId, requestId].filter(value => typeof value === 'string' && value);
  return `${message} [${codes.join(', ')}]`;
}

/** Imports each file in turn and sums up what was left out or could not be opened, and why. */
export async function importFiles(files: File[], open: NonNullable<OfficeBridge['importPresentation']>, t: Translate) {
  const failed: string[] = [];
  const omitted = { charts: 0, drawings: 0, pictures: 0 };
  let hidden = 0;
  let tables = 0;
  let count = 0;
  for (const file of files) {
    if (!/\.(?:pptx|potx)$/iu.test(file.name)) {
      failed.push(`${file.name}: ${t('This is not a PowerPoint (.pptx or .potx) file.')}`);
      continue;
    }
    try {
      const result = await open(file);
      count++;
      omitted.charts += result.omitted.charts;
      omitted.drawings += result.omitted.drawings;
      omitted.pictures += result.omitted.pictures;
      hidden += result.omitted.hiddenSlides ?? 0;
      tables += result.omitted.tables ?? 0;
    } catch (error) {
      failed.push(`${file.name}: ${importReason(error, t)}`);
    }
  }
  return [
    t('Imported decks: {count}. Omitted charts: {charts}, drawings: {drawings}, pictures: {pictures}.', { count, ...omitted }),
    hidden && t('Hidden slides imported as visible: {count}.', { count: hidden }),
    tables && t('Tables imported as plain text: {count}.', { count: tables }),
    failed.length && t('Could not open: {files}', { files: failed.join('; ') }),
  ].filter(Boolean).join(' ');
}
