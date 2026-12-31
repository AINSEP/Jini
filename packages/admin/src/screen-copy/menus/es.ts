
export const MENUS_LIST_I18N = {
    "Loading menus…": "Cargando menús…",
    "Build navigation menus for your theme's header and footer.":
      "Crea menús de navegación para el encabezado y el pie de página de tu tema.",
    // Menus.tsx
    Content: "Contenido",
    Menus: "Menús",
    "Add New": "Agregar nuevo",
    "No menus yet.": "Aún no hay menús.",
    "Create your first menu to get started.": "Crea tu primer menú para comenzar.",
    Title: "Título",
    Status: "Estado",
    Actions: "Acciones",
    "Move to trash?": "¿Mover a la papelera?",
    "Move to trash": "Mover a la papelera",
    'Move "{title}" to trash?': "¿Mover \"{title}\" a la papelera?",
    "This item changed since you loaded it. Reload and try again.": "Este elemento cambió desde que lo cargaste. Actualiza e inténtalo de nuevo.",
    Trash: "Papelera",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Cargando menú…",
    "Menu slug": "Slug del menú",
    Back: "Atrás",
    // MenuEditor.tsx
    "New menu": "Nuevo menú",
    "Edit menu": "Editar menú",
    "Build this menu's items and where each one links to.":
      "Crea los elementos de este menú y a dónde enlaza cada uno.",
    Save: "Guardar",
    "Menu title": "Título del menú",
    Label: "Etiqueta",
    URL: "URL",
    Route: "Ruta",
    Entry: "Entrada",
    Term: "Término",
    "+ child": "+ hijo",
    "+ Add item": "+ Agregar elemento",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "Este menú cambió mientras lo editabas. Tus cambios siguen aquí. Cópialos antes de recargar.",
    "This menu is no longer available. Copy your edits before leaving.": "Este menú ya no está disponible. Copia tus cambios antes de salir.",
    "failed to load menu": "no se pudo cargar el menú",
    "Remove \"{label}\"? This will also remove {count} nested item.": "¿Quitar «{label}»? También se quitará {count} elemento anidado.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "¿Quitar «{label}»? También se quitarán {count} elementos anidados.",
    "this item": "este elemento",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Nombre de la ruta",
    "route name": "nombre de la ruta",
    "Entry ID": "ID de la entrada",
    "entry id": "id de la entrada",
    "Term ID": "ID del término",
    "term id": "id del término",
    "Taxonomy": "Taxonomía",
    "taxonomy": "taxonomía",
    "Item label": "Etiqueta del elemento",
    "Link type": "Tipo de enlace",
    "Move up": "Subir",
    "Move item up": "Subir elemento",
    "Move down": "Bajar",
    "Move item down": "Bajar elemento",
    "Add child item": "Agregar elemento hijo",
    "Remove item": "Quitar elemento",
    "Choose a parent": "Elegir un elemento padre",
    "Move to parent": "Mover al padre",
    "Move to top level": "Mover al nivel superior",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "Copiar inserción HTML",
    Options: "Opciones",
    HTML: "HTML",
    "Menu HTML": "HTML del menú",
    "Menu editor mode": "Modo del editor de menú",
    "Copied!": "¡Copiado!",
    "Could not copy embed": "No se pudo copiar la inserción",
    Advanced: "Avanzado",
    "CSS class": "Clase CSS",
    Icon: "Icono",
    Description: "Descripción",
    "Link rel": "Atributo rel del enlace",
    "Open in new tab": "Abrir en una pestaña nueva",
  };

export const PAGE_LINK_COPY = ["Página","Elige una página…","Página no publicada"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
