
export const DASHBOARD_LOCALES_A = {
    Overview: "Resumen",
    Dashboard: "Panel",
    "Everything happening on this site at a glance.": "Todo lo que ocurre en este sitio, de un vistazo.",
    "View site ↗": "Ver sitio ↗",
    Posts: "Entradas",
    Pages: "Páginas",
    Media: "Multimedia",
    Comments: "Comentarios",
    "items in the library": "elementos en la biblioteca",
    "Recently updated": "Actualizado recientemente",
    "All posts": "Todas las entradas",
    "Could not load recent activity.": "No se pudo cargar la actividad reciente.",
    "Loading…": "Cargando…",
    "Nothing published or drafted yet.": "Aún no hay nada publicado ni en borrador.",
    "Create a post or page and it will show up here.": "Crea una entrada o página y aparecerá aquí.",
    Untitled: "Sin título",
    Appearance: "Apariencia",
    "Active theme": "Tema activo",
    "Your public site is live and serving this theme.": "Tu sitio público está activo y usa este tema.",
    // Hook-level error strings (use-dashboard.hooks.ts) — these never got translated during the
    // JSX-only pass since they live in `.hooks.ts` files. NOT the same boundary as the
    // `rules.ts` stat-meta note above: those are pure computed labels asserted on literally by
    // `rules.unit.test.ts`, these are `describeApiError` fallback strings.
    "failed to load posts": "no se pudieron cargar las entradas",
    "failed to load pages": "no se pudieron cargar las páginas",
    "failed to load media": "no se pudo cargar el contenido multimedia",
    "failed to load comments": "no se pudieron cargar los comentarios",
    "failed to load the active theme": "no se pudo cargar el tema activo",
    // plan-publish-sections-2026-09-25.md §2 S2 — the dialog's scope-aware title/idle-button labels.
    "Publish all content": "Publicar todo el contenido",
    // Owner 2026-10-06 — the Dashboard header button's own short label; the dialog it opens keeps
    // "Publish all content" as its title.
    "Publish All": "Publicar todo",
    "Publish pages": "Publicar páginas",
    "Publish posts": "Publicar entradas",
    "Publish media": "Publicar multimedia",
    "Publish menus": "Publicar menús",
    "Publish redirects": "Publicar redirecciones",
    "Publish themes": "Publicar temas",
    "Publish forms": "Publicar formularios",
    "Publish collections": "Publicar colecciones",
    "Publish categories & tags": "Publicar categorías y etiquetas",
    "Publish widgets": "Publicar widgets",
    "Publish item": "Publicar elemento",
    // Owner decision 2026-09-25 — the Publish dialog's description line, per section.
    "Sends your pages to the live site.": "Envía tus páginas al sitio en vivo.",
    "Sends your posts to the live site.": "Envía tus entradas al sitio en vivo.",
    "Sends your media to the live site.": "Envía tu multimedia al sitio en vivo.",
    "Sends your menus to the live site.": "Envía tus menús al sitio en vivo.",
    "Sends your redirects to the live site.": "Envía tus redirecciones al sitio en vivo.",
    "Sends your themes to the live site.": "Envía tus temas al sitio en vivo.",
    "Sends your forms to the live site.": "Envía tus formularios al sitio en vivo.",
    "Sends your collections and their entries to the live site.": "Envía tus colecciones y sus entradas al sitio en vivo.",
    "Sends your categories and tags to the live site.": "Envía tus categorías y etiquetas al sitio en vivo.",
    "Sends your widgets and widget regions to the live site.": "Envía tus widgets y regiones de widgets al sitio en vivo.",
    // Plan G1 — the Publish dialog's type column (`PUBLISH_SECTIONS` typeLabelKeys).
    Page: "Página",
    Post: "Entrada",
    Menu: "Menú",
    Redirect: "Redirección",
    Theme: "Tema",
    Form: "Formulario",
    Collection: "Colección",
    Entry: "Registro",
    Taxonomy: "Taxonomía",
    Term: "Término",
    Widget: "Widget",
    "Widget region": "Región de widgets",
    // The Publish dialog's held-back lines (`liveGapLinesFor`) — plural type names and the sentence.
    Menus: "Menús",
    Redirects: "Redirecciones",
    Themes: "Temas",
    Forms: "Formularios",
    Collections: "Colecciones",
    Entries: "Registros",
    Taxonomies: "Taxonomías",
    Terms: "Términos",
    Widgets: "Widgets",
    "Widget regions": "Regiones de widgets",
    "Publish site settings": "Publicar ajustes del sitio",
    "Sends your site title and SEO defaults to the live site.": "Envía el título del sitio y los valores SEO predeterminados al sitio en vivo.",
    "Site setting": "Ajuste del sitio",
    "Site settings": "Ajustes del sitio",
    "can't publish yet: the live site needs an update first.": "aún no se pueden publicar: primero hay que actualizar el sitio en vivo.",
    "Update the live site first": "Actualiza primero el sitio en vivo",
    "Sends this item to the live site.": "Envía este elemento al sitio en vivo.",
    // Owner decision 2026-09-25 — the note on media carried along with the pages/posts that use it.
    "Used by these pages": "Usado por estas páginas",
    "Used by these posts": "Usado por estas entradas",
    "Used by these pages and posts": "Usado por estas páginas y entradas",
    "Used by items you're publishing": "Usado por los elementos que publicas",
    // Owner 2026-09-26 — the Publish dialog's fold row, "<N> already up to date".
    "already up to date": "ya actualizados",
    "{count} published": "{count} publicados",
    "{count} draft": "{count} borrador",
    "{count} drafts": "{count} borradores",
    "nothing to review": "nada que revisar",
    "awaiting moderation": "esperando moderación",
    "It is recommended to change your password before deploying": "Se recomienda cambiar tu contraseña antes de desplegar",
    "Change password": "Cambiar contraseña",
    Dismiss: "Descartar",
    // Site-key plan (2026-09-24) §A.6 — the dashboard's site-key warning banner (`rules.ts`'s
    // `siteKeyBanner`).
    "This site has saved credentials, but no site key was found to open them.":
      "Este sitio tiene credenciales guardadas, pero no se encontró ninguna clave del sitio para abrirlas.",
    "This site's key doesn't match the one its data was saved with. Saved credentials can't be opened.":
      "La clave de este sitio no coincide con la que se usó para guardar sus datos. Las credenciales guardadas no se pueden abrir.",
    "This site's key isn't in a usable format. Saved credentials can't be opened.":
      "La clave de este sitio no tiene un formato utilizable. Las credenciales guardadas no se pueden abrir.",
  };

export const copy = {
  ...DASHBOARD_LOCALES_A,
};
