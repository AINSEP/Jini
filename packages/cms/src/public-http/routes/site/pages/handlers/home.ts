import { PostNotFoundError, type PublicPostRecord } from '../../../../../posts/post.js';
import { comparePostsByDisplayDate } from '@jini-ai/core/scheduled-publish';
import type { RenderSiteRequired } from '../../../../http/site/render-site.js';
import { ListingBatchNotFoundError } from '../../../../../listing/request-state.js';
import { hasStaticThemeIndex } from '../static-tier.js';
import { preparePageRouteContext, resolvePageRouteTheme } from '../page-route-context.js';

export async function serveHomePage<TTheme extends { manifest: { tier: string }; pages: Readonly<Record<string, string>> }, TMenu, TResolver, TContext, TVisitor>(required: {
  preRedirect: () => Promise<boolean>; rootPath: string;
  context: Parameters<typeof preparePageRouteContext<TResolver, TContext>>[0]["ports"];
  noThemeId: string; resolveActiveTheme: (required: { activeThemeId: string }) => TTheme | string | null; sendNoThemesInstalled: () => void;
  readHomePage: () => Promise<{ post: PublicPostRecord }>;
  decidePostMemberAccess: (required: { resolver: TResolver; post: PublicPostRecord; context: TContext }) => { allowed: boolean };
  resolveStaticMenusForRender: (required: { theme: TTheme | null; currentPath: string }) => Promise<Readonly<Record<string, TMenu>>>;
  renderTemplateBranchIfEligible: (required: { theme: TTheme | null; post: PublicPostRecord; staticMenus: Readonly<Record<string, TMenu>>; siteAssistantEnabled: NonNullable<RenderSiteRequired['siteAssistantEnabled']> }, optional: { postPreviewsAccess: { resolver: TResolver; context: TContext } }) => Promise<string | undefined>;
  renderGenericPostPage: (required: { theme: TTheme | null; post: PublicPostRecord; posts: PublicPostRecord[]; siteAssistantEnabled: NonNullable<RenderSiteRequired['siteAssistantEnabled']> }) => Promise<string>;
  title: () => Promise<string>; widgets: (required: { theme: TTheme | null }) => Promise<RenderSiteRequired['widgets']>;
  mediaTransformVersions: () => Promise<RenderSiteRequired['mediaTransformVersions']>;
  extraHead: (required: { route: 'home'; siteTitle: string; post: undefined }) => Promise<string>;
  staticIndex: (required: { theme: TTheme & { pages: { index: string } }; staticMenus: Readonly<Record<string, TMenu>>; extraHead: string; siteAssistantEnabled: NonNullable<RenderSiteRequired['siteAssistantEnabled']>; access: { resolver: TResolver; context: TContext } }) => Promise<void>;
  timeZone: () => Promise<string>;
  mediaAssetMetadata: (required: { post: undefined }, optional: { listed: PublicPostRecord[] }) => Promise<RenderSiteRequired['mediaAssetMetadata']>;
  listingAfter: () => number;
  renderSite: (required: { theme: TTheme | null; route: 'home'; siteTitle: string; timeZone: string; posts: PublicPostRecord[]; listing: { pagePath: string; after: number }; widgets: RenderSiteRequired['widgets']; mediaTransformVersions: RenderSiteRequired['mediaTransformVersions']; mediaAssetMetadata: RenderSiteRequired['mediaAssetMetadata']; extraHead: string; siteAssistantEnabled: NonNullable<RenderSiteRequired['siteAssistantEnabled']>; staticMenus: Readonly<Record<string, TMenu>> }) => Promise<string>;
  perVisitor: () => TVisitor; send: (required: { html: string; perVisitor: TVisitor }) => Promise<void>;
  listingFailure: () => void; reportFault: (error: unknown) => void; sendFault: () => void;
}, _optional = {}): Promise<void> {
  try {
    if (await required.preRedirect()) return;
    const context = await preparePageRouteContext({ ports: required.context, home: true });
    // Newest display date first, the order every post listing uses (it was insertion order).
    context.visiblePosts.sort(comparePostsByDisplayDate);
    // No installed theme is an error; the no-theme sentinel intentionally renders unstyled.
    const resolved = resolvePageRouteTheme({ resolved: required.resolveActiveTheme({ activeThemeId: context.activeThemeId }), noThemeId: required.noThemeId });
    if (resolved.kind === 'missing') { required.sendNoThemesInstalled(); return; }
    const theme = resolved.theme;
    const found = await required.readHomePage().catch((err) => {
      if (err instanceof PostNotFoundError) return null;
      throw err;
    });
    // A member-gated root page falls back to the theme without revealing its existence.
    const homePage = found && required.decidePostMemberAccess({ resolver: context.memberAccessResolver, post: found.post, context: context.memberContext }).allowed ? found.post : undefined;
    if (homePage) { await serveContentHomePage({ ports: required, theme, homePage, context }); return; }
    await serveDefaultHomePage({ ports: required, theme, context });
  } catch (err) {
    if (err instanceof ListingBatchNotFoundError) return required.listingFailure();
    required.reportFault(err); required.sendFault();
  }
}

/** `GET /` when a Page claims `/`: the template branch when eligible, else the generic post page. */
async function serveContentHomePage<TTheme extends { manifest: { tier: string }; pages: Readonly<Record<string, string>> }, TMenu, TResolver, TContext, TVisitor>(required: {
  ports: Parameters<typeof serveHomePage<TTheme, TMenu, TResolver, TContext, TVisitor>>[0]; theme: TTheme | null; homePage: PublicPostRecord;
  context: Awaited<ReturnType<typeof preparePageRouteContext<TResolver, TContext>>>;
}, _optional = {}): Promise<void> {
  const { ports, theme, homePage, context: { siteAssistantEnabled, memberAccessResolver, memberContext, visiblePosts } } = required;
  const staticMenus = await ports.resolveStaticMenusForRender({ theme, currentPath: ports.rootPath });
  const templateHtml = await ports.renderTemplateBranchIfEligible({ theme, post: homePage, staticMenus, siteAssistantEnabled }, { postPreviewsAccess: { resolver: memberAccessResolver, context: memberContext } });
  const html = templateHtml ?? (await ports.renderGenericPostPage({ theme, post: homePage, posts: visiblePosts, siteAssistantEnabled }));
  // Member access and form feedback make this response visitor-specific.
  await ports.send({ html, perVisitor: ports.perVisitor() });
}

async function serveDefaultHomePage<TTheme extends { manifest: { tier: string }; pages: Readonly<Record<string, string>> }, TMenu, TResolver, TContext, TVisitor>(required: {
  ports: Parameters<typeof serveHomePage<TTheme, TMenu, TResolver, TContext, TVisitor>>[0]; theme: TTheme | null;
  context: Awaited<ReturnType<typeof preparePageRouteContext<TResolver, TContext>>>;
}, _optional = {}): Promise<void> {
  const { ports, theme, context: { siteAssistantEnabled, memberAccessResolver, memberContext, visiblePosts } } = required;
  const siteTitle = await ports.title();
  const [widgets, mediaTransformVersions, extraHead, staticMenus] = await Promise.all([
    ports.widgets({ theme }), ports.mediaTransformVersions(), ports.extraHead({ route: 'home', siteTitle, post: undefined }), ports.resolveStaticMenusForRender({ theme, currentPath: ports.rootPath }),
  ]);
  const index = { theme };
  if (hasStaticThemeIndex(index)) {
    // Use the shared static pipeline so widgets and collection markers resolve here too.
    await ports.staticIndex({ theme: index.theme, staticMenus, extraHead, siteAssistantEnabled, access: { resolver: memberAccessResolver, context: memberContext } });
    return;
  }
  const html = await ports.renderSite({ theme, route: 'home', siteTitle, timeZone: await ports.timeZone(), posts: visiblePosts,
    listing: { pagePath: ports.rootPath, after: ports.listingAfter() }, widgets, mediaTransformVersions,
    // Featured image (2026-10-05): resolves only the listed posts' featured ids for post cards.
    mediaAssetMetadata: await ports.mediaAssetMetadata({ post: undefined }, { listed: visiblePosts }), extraHead, siteAssistantEnabled, staticMenus });
  // Member access and form feedback make this response visitor-specific.
  await ports.send({ html, perVisitor: ports.perVisitor() });
}
