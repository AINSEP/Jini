import { injectFormSubmissionResultIntoHtml } from '../../../../forms/result-html.js';
import { markOffSiteLinksOpenInNewTab } from '../../../../presentation/html.js';
import { expandPartials, markersOfType, PARTIAL_MARKER_TYPE, type PartialSlotDescriptor } from '../../../../widgets/markers/index.js';

// This host composition entry aggregates forms, presentation and widgets. Its manifest declares
// that closure explicitly; the individual domain entries remain independently isolated.

/** Plugin admission belongs to the injected plugin host; placement uses the CMS's shared
 * partial marker parser/expander. No CMS widget registry or resolver is replaced.
 * The validator is injected so this universal leaf never loads a server HTML parser. */
export function createPublicPageWidgetRenderer({ defaultSlots, validateHtml }: {
  defaultSlots: Readonly<Record<string, PartialSlotDescriptor>>;
  validateHtml: (required: { html: string }, optional?: Record<string, never>) => string;
}, _optional: Record<string, never> = {}) {
  return {
    readNames: ({ html }: { html: string }, _options: Record<string, never> = {}): readonly string[] =>
      markersOfType({ html, type: PARTIAL_MARKER_TYPE }).flatMap(marker => marker.id ? [marker.id] : []),
    validateHtml,
    expand: ({ html, partials, slots }: {
      html: string; partials: Readonly<Record<string, string>>; slots: Record<string, { source: string }>;
    }, _options: Record<string, never> = {}): string =>
      expandPartials({ defaultSlots, html, theme: { partials: { ...partials }, manifest: { slots } } }),
  };
}

/**
 * Every public render branch finishes links and form feedback in the same order, regardless of
 * which theme tier (static/declarative/templated/handlebars), or home/page/post/marketing/bare-page
 * branch, produced the HTML.
 *
 * Owner rule (2026-09-24): links should open a new tab. Apply it once in the shared finalization
 * step instead of requiring every theme or authored page to add target="_blank" to off-site
 * links. The host supplies its parsed, port-free hostname so absolute same-site links stay local.
 *
 * Attempt tokens are a separate, later step: a live response gets its own token so a double-clicked
 * Send stores one submission. An exported
 * file is shared by every visitor and re-published on every export. Baking a token into it would
 * share that token and change every exported page on every publish, so exported forms omit it.
 * @complexity O(html length), one pass per transform.
 */
export function finishPublicPageFormResult({ html, siteHost, formResult, markup, feedback }: {
  html: string; siteHost: string;
  formResult: Parameters<typeof injectFormSubmissionResultIntoHtml>[0]['result'];
  markup: Parameters<typeof injectFormSubmissionResultIntoHtml>[0]['markup'];
  feedback: Parameters<typeof injectFormSubmissionResultIntoHtml>[0]['feedback'];
}, _optional: Record<string, never> = {}): string {
  return injectFormSubmissionResultIntoHtml({
    html: markOffSiteLinksOpenInNewTab({ html, siteHost }), result: formResult, markup, feedback,
  });
}
