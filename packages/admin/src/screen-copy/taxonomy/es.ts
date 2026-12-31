
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Todavía no hay taxonomías",
    "Copy HTML embed": "Copiar inserción HTML",
    "Copied!": "¡Copiado!",
    "Could not copy embed": "No se pudo copiar la inserción",
    Content: "Contenido",
    "Categories & Tags": "Categorías y etiquetas",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "Organiza el contenido con taxonomías y términos — categorías, etiquetas y cualquier jerarquía personalizada que definas.",
    "New taxonomy": "Nueva taxonomía",
    // NewTermForm
    "+ Add term": "+ Agregar término",
    "New term in {name}": "Nuevo término en {name}",
    "Term name": "Nombre del término",
    "(top level)": "(nivel superior)",
    "Add term": "Agregar término",
    // NewTaxonomyForm
    Hierarchical: "Jerárquica",
    "Create taxonomy": "Crear taxonomía",
  };

export const TAXONOMY_MERGE_I18N = {
    // Merge wizard
    "Merge into another term": "Combinar con otro término",
    "Choose a term…": "Elige un término…",
    "Planning…": "Planificando…",
    "Plan merge": "Planificar combinación",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Esto moverá {count} asignación(es) de contenido superpuestas al término de destino y combinará",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "con él. Confirmar emite un token de ejecución único — todavía no se combina nada.",
    "Confirming…": "Confirmando…",
    "Confirm merge": "Confirmar combinación",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Confirmado. Ejecutar combina los términos ahora — esto no se puede deshacer.",
    "Merging…": "Combinando…",
    "Execute merge": "Ejecutar combinación",
  };

export const TAXONOMY_DETAIL_I18N = {
    // TermDetailPanel
    Parent: "Elemento superior",
    Version: "Versión",
    Rename: "Renombrar",
    // Delete dialogs
    "Delete term": "Eliminar término",
    "Delete taxonomy": "Eliminar taxonomía",
    "Move to trash?": "¿Mover a la papelera?",
    "Move to trash": "Mover a la papelera",
    'Move "{name}" to trash?': "¿Mover \"{name}\" a la papelera?",
    'Move "{name}" and its terms to trash?': "¿Mover \"{name}\" y sus términos a la papelera?",
    "No terms yet.": "Aún no hay términos.",
  };

export const TAXONOMY_HOOKS_I18N = {
    // Hook-level notice/error strings (use-new-taxonomy-form.hooks.ts, use-new-term-form.hooks.ts,
    // use-term-detail-panel.hooks.ts, use-taxonomy.hooks.ts, use-merge-term-section.hooks.ts) —
    // these never got translated during the JSX-only pass since they live in `.hooks.ts` files.
    "Name is required.": "El nombre es obligatorio.",
    "Failed to create taxonomy": "No se pudo crear la taxonomía",
    "Failed to create term": "No se pudo crear el término",
    "Renamed.": "Renombrado.",
    "Failed to rename term": "No se pudo renombrar el término",
    "failed to load taxonomies": "no se pudieron cargar las taxonomías",
    "Failed to delete term": "No se pudo eliminar el término",
    "Failed to delete taxonomy": "No se pudo eliminar la taxonomía",
    "Failed to plan the merge": "No se pudo planificar la combinación",
    "Failed to confirm the merge": "No se pudo confirmar la combinación",
    "Failed to execute the merge": "No se pudo ejecutar la combinación",
    "Actions for taxonomy \"{name}\"": "Acciones para la taxonomía \"{name}\"",
    "Actions for term \"{name}\"": "Acciones para el término \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Ver más", "Show less": "Ver menos", "Search terms": "Buscar términos" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Escribe un nombre y pulsa Intro" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Marca las categorías y etiquetas que correspondan y luego guarda.", "Save categories & tags": "Guardar categorías y etiquetas", "Categories & tags saved.": "Categorías y etiquetas guardadas.", "Failed to save categories & tags": "No se pudieron guardar las categorías y etiquetas", "Loading categories & tags…": "Cargando categorías y etiquetas…", "Failed to load categories & tags": "No se pudieron cargar las categorías y etiquetas" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
