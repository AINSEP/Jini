# Cookie Consent screen

Administration → Cookie Consent (`?tab=overview|banner|look|rules`). Edits autosave as a draft
revision; the live site changes only on Publish.

## Wiring

**Needs injected** (all required, from the host):

- `CookieConsentProps.port: ConsentRevisionsPort`, built with `createConsentRevisionsPort({ request, workspaceId })`
  over the host's authenticated admin request (`ConsentRequest`).
- `CookieConsentProps.useTranslate: () => ConsentTranslation`: the host hook that resolves the admin locale
  and memoizes `consentTranslation({ locale })`.
- `CookieConsentProps.errors: ConsentErrors`: `isConflict` (HTTP 409) and `describe` over the host's error class.
- `CookieConsentProps.ui: ConsentScreenUi`: the consent engine's `BannerFields`, `LookFields`,
  `RulesFields`, `PreviewFrame`, `previewDesktopWidth` and `previewScale`.
- Optional `CookieConsentProps.onLeaveSaveFailed({ message })`: leaving the page saves any waiting edit; if that
  save fails the page is already gone, so the host shows the message (the browser's own alert when omitted).
  Edits whose save was refused are not sent again after the person agrees to leave without them.
- An `<AdminKitProvider>` above the page (kit `TabBar`, kit theme `defaultAdminTheme.light`).
- The stylesheet `consent-settings.css` (`jini-consent-*` classes, admin tokens only), loaded by the host It reads its paint as `--jini-admin-*` custom properties (`space-1..5`, `border`, `border-strong`, `fg`, `fg-2`, `muted`, `text-xs/sm/base`, `primary`, `focus-ring`, `danger`, `font-ui`, `font-mono`, `r-sm`, `r-md`, `surface`, `surface-2`, `accent-text`), each falling back to the shared `--jini-*` token; a host with its own theme names maps them on the elements the sheet styles.
- Host CSS for the shared shapes the page renders — `jini-page-header|header-text|kicker|title|description|actions`,
  `jini-card|card-head|card-title|card-lead`, `jini-notice jini-notice-error|warning`, `jini-btn-primary|secondary`,
  `jini-status jini-status-ok|neutral`. The root is `.jini-consent-page`, deliberately NOT `.jini-page`, so a
  host's `.jini-page`-scoped kit rules do not restyle the consent engine's fields; scope these under it.

**Provides**: `CookieConsent`, the revisions port factory and wire types (`settings.hooks`), autosave
(`consent-autosave`), pure page decisions (`rules`), the page hooks (`use-consent-page.hooks`) and the
21-locale dictionary (`consent-dictionary`, split into `consent-dictionary.locales-*.ts`).

```tsx
import { CookieConsent, type ConsentScreenUi } from '@jini-ai/admin/screens/consent/CookieConsent';
import { createConsentRevisionsPort } from '@jini-ai/admin/screens/consent/settings.hooks';
import '@jini-ai/admin/screens/consent/consent-settings.css';

const port = createConsentRevisionsPort({ request: hostRequest, workspaceId });
const errors = { isConflict: ({ error }) => isHttp409(error), describe: ({ error, fallback }) => describe(error, fallback) };
export const ConsentPage = ({ tabId }: { tabId: string | null }) =>
  <CookieConsent tabId={tabId} port={port} useTranslate={useHostConsentTranslate} errors={errors} ui={engineUi} />;
```

**Never imports**: the host's request/config modules, the host's locale hook, `@jini-ai/cookie-consent`
(its sections arrive through `ui`), or any host theme.
