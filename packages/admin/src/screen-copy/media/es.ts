
export const MEDIA_ADDONS_I18N = {
    Close: "Cerrar", "Previous asset": "Recurso anterior", "Next asset": "Recurso siguiente", Media: "Medios", "Loading media…": "Cargando medios…", "Remote image URL": "URL de imagen remota", "Import from URL": "Importar desde URL", "Importing…": "Importando…", "Imported image alt text (optional)": "Texto alternativo de la imagen importada (opcional)", "Could not import media.": "No se pudo importar el archivo.",
    "Created by": "Creado por", Unknown: "Desconocido", Provider: "Proveedor", Model: "Modelo", "Upload image": "Subir imagen", Import: "Importar", "Enter an https:// image URL.": "Introduce una URL de imagen https://.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "Los elementos que se muevan ahora a la papelera se eliminarán permanentemente después de {days} días. Los elementos anteriores conservan la fecha indicada en su fila.", "Kept until deleted": "Se conserva hasta eliminarlo", "{days} days left": "Quedan {days} días", "Trash is empty.": "La papelera está vacía.", "Media you trash appears here.": "Los medios que envíes a la papelera aparecerán aquí.", Restore: "Restaurar", "failed to restore": "no se pudo restaurar", "Long image": "Imagen larga",
    "That media item wasn't found.": "No se encontró ese elemento multimedia.", "Extra large": "Extragrande", "Size": "Tamaño", "Small": "Pequeño", "Medium": "Mediano", "Large": "Grande", "Upload video": "Subir video", "Upload image or video": "Subir imagen o video",
    "Video captions": "Subtítulos del video", "WebVTT file": "Archivo WebVTT", "No captions": "Sin subtítulos", "Could not load caption files.": "No se pudieron cargar los archivos de subtítulos.", "Caption language": "Idioma de los subtítulos", "Caption label": "Etiqueta de los subtítulos", "This file is too large to upload here. The limit is {limit} MiB.": "Este archivo es demasiado grande para subirlo aquí. El límite es de {limit} MiB.", "more media could not be loaded": "no se pudieron cargar más archivos multimedia",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    // MediaPurgeDialog
    "Delete permanently?": "¿Eliminar permanentemente?",
    "Delete permanently": "Eliminar permanentemente",
    "Permanently delete": "¿Eliminar permanentemente",
    "This cannot be undone.": "Esto no se puede deshacer.",
    // rules.ts's mediaRowMenuItems row-menu labels — outside the original `.tsx`-only pass's
    // scope. "Close editing"/"Edit metadata" compose this file's own established "Editando"
    // (Editing) root; "Trash" reuses the noun already established elsewhere in the app
    // (`lib/admin-nav-i18n.ts`, `widgets-i18n.ts`) for this same row-menu-verb usage.
    "Close editing": "Cerrar edición",
    "Edit metadata": "Editar metadatos",
    Trash: "Papelera",
    // Post editor's `media` node view (`lib/media-embed-extension.tsx`) and its Edit dialog
    // (`components/MediaEditDialog`). "Remove" takes the node out of the post; it never deletes the asset.
    Edit: "Editar",
    Replace: "Reemplazar",
    Remove: "Quitar",
    "Media unavailable": "Contenido multimedia no disponible",
    "Broken media reference": "Referencia multimedia rota",
    "Edit this instance": "Editar esta instancia",
    "Actions for \"{title}\"": "Acciones para \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    // EditMediaPanel
    Editing: "Editando",
    Title: "Título",
    Alt: "Alt",
    Slug: "Slug",
    Caption: "Leyenda",
    Credit: "Crédito",
    "Width (px)": "Ancho (px)",
    "Height (px)": "Alto (px)",
    "CSS class (optional)": "Clase CSS (opcional)",
    "File URL": "URL del archivo",
    "Embed code": "Código de inserción",
    sha256: "sha256",
    Copied: "Copiado",
    Copy: "Copiar",
    "Saving…": "Guardando…",
    Save: "Guardar",
    Cancel: "Cancelar",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "Seleccionar {title}",
    "{count} selected": "{count} seleccionados",
    "Move to Trash": "Mover a la papelera",
    // Hook-level notice/error strings (use-media.hooks.ts, use-edit-media-panel.hooks.ts) — these
    // never got translated during the JSX-only pass since they live in `.hooks.ts` files.
    "failed to load media": "no se pudo cargar el contenido multimedia",
    "upload failed": "no se pudo subir",
    "delete failed": "no se pudo eliminar",
    "failed to save media metadata": "no se pudieron guardar los metadatos multimedia",
    "Drop the file to upload": "Suelta el archivo para subirlo",
    "This file type can't be uploaded here.": "Este tipo de archivo no se puede subir aquí.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "Atributos HTML (opcional)",
    "Event handler attributes like '{attribute}' are not allowed.": "No se permiten atributos de controlador de eventos como '{attribute}'.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' no puede usar un valor javascript:.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' no puede usar un valor de estilo no seguro.",
    "Could not parse HTML attributes near '{fragment}'.": "No se pudieron analizar los atributos HTML cerca de '{fragment}'.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' no es un atributo HTML permitido.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "Contenido",
    "Upload and manage image and video assets used across the site.":
      "Sube y administra los recursos de imagen y video usados en todo el sitio.",
    // Tab strip (`use-media-tabs.hooks.ts`'s `MEDIA_TABS`)
    All: "Todos",
    Images: "Imágenes",
    Videos: "Videos",
    "External Providers": "Proveedores externos",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Aún no hay imágenes.",
    "No videos yet.": "Aún no hay videos.",
    "Uploaded images appear here once you add them.": "Las imágenes subidas aparecerán aquí.",
    "Uploaded videos appear here once you add them.": "Los videos subidos aparecerán aquí.",
    "Some items have no detected type and aren't shown in this tab.": "Algunos elementos no tienen un tipo detectado y no se muestran en esta pestaña.",
    "You can find them on the All tab.": "Puedes encontrarlos en la pestaña Todos.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Ordenar por",
    "Created (newest first)": "Creación (más reciente primero)",
    "Alphabetical (A–Z)": "Alfabético (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "Editar \"{title}\"",
    "View \"{title}\" larger": "Ver \"{title}\" más grande",
    "native": "tamaño original",
    "failed to read file": "no se pudo leer el archivo",
    // Toolbar
    "File to upload": "Archivo para subir",
    "Choose file": "Elegir archivo",
    "No file chosen": "No se ha elegido ningún archivo",
    "Alt text (optional)": "Texto alternativo (opcional)",
    "Uploading…": "Subiendo…",
    Upload: "Subir",
    // Empty state
    "No media uploaded yet.": "Aún no se ha subido contenido multimedia.",
    "Use Upload image above to add your first file.": "Usa Subir imagen arriba para añadir tu primer archivo.",
    // MediaPreview
    "Preview not available": "Vista previa no disponible",
    "Untitled asset": "Recurso sin título",
    "Download original": "Descargar original",
  };

export const copy = {
  ...MEDIA_LIBRARY_I18N,
  ...MEDIA_TOOLBAR_BASE_I18N,
  ...MEDIA_EDIT_PANEL_I18N,
  ...MEDIA_HTML_ATTRIBUTES_I18N,
  ...MEDIA_DIALOGS_BASE_I18N,
  ...MEDIA_HOOKS_I18N,
  ...MEDIA_ADDONS_I18N,
};
