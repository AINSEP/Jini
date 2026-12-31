
export const COLLECTIONS_LIST_I18N = {
    // Collections.tsx — list
    Content: "Contenido",
    Collections: "Colecciones",
    "Content types you define, each with its own set of entries.":
      "Tipos de contenido que defines, cada uno con su propio conjunto de entradas.",
    "New content type": "Nuevo tipo de contenido",
    Label: "Etiqueta",
    Key: "Clave",
    Fields: "Campos",
    "Queryable fields": "Campos consultables",
    Status: "Estado",
    Entries: "Entradas",
    More: "Más",
    "Manage entries": "Administrar entradas",
    "No Collections yet.": "Aún no hay colecciones.",
    "Create your first content type to start adding entries.":
      "Crea tu primer tipo de contenido para empezar a agregar entradas.",
    // LifecycleConfirmDialog
    Deprecate: "Marcar obsoleto",
    Delete: "Eliminar definitivamente",
    // rules.ts's contentTypeMenuItems row-menu label — outside the original `.tsx`-only pass's scope.
    Reactivate: "Reactivar",
    "Deprecate content type": "Marcar tipo de contenido como obsoleto",
    "Delete content type": "Eliminar tipo de contenido definitivamente",
    "Actions for content type \"{label}\"": "Acciones para el tipo de contenido \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    // NewContentTypeDialog / EditFieldsDialog (shared field-row copy)
    Field: "Campo",
    Name: "Nombre",
    Kind: "Tipo",
    Required: "Obligatorio",
    "Use for filtering and sorting": "Usar para filtrar y ordenar",
    "Remove field": "Quitar campo",
    "Add field": "Agregar campo",
    "Saving…": "Guardando…",
    "Create content type": "Crear tipo de contenido",
    Cancel: "Cancelar",
    "Edit fields —": "Editar campos —",
    "Save fields": "Guardar campos",
    // rules.ts's contentTypeMenuItems row-menu label — outside the original `.tsx`-only pass's
    // scope; reuses this dictionary's own "Editar campos" wording (the dialog-title variant above
    // just drops the trailing em dash for a short row-menu label).
    "Edit fields": "Editar campos",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    // CollectionEntries.tsx
    "All \"{label}\" entries in this collection.": "Todas las entradas de \"{label}\" en esta colección.",
    "New entry": "Nueva entrada",
    "No entries yet in {label}.": "Aún no hay entradas en {label}.",
    Title: "Título",
    Updated: "Actualizado",
    // CollectionEntryEditor.tsx
    "Edit {label} entry": "Editar entrada de {label}",
    "New {label} entry": "Nueva entrada de {label}",
    "Update this entry's title, fields, and body.": "Actualiza el título, los campos y el cuerpo de esta entrada.",
    "Entry title": "Título de la entrada",
    Save: "Guardar",
    Publish: "Publicar",
    Unpublish: "Anular publicación",
  };

export const COLLECTIONS_HOOKS_I18N = {
    // Hook-level notice/error strings (use-collection-entries.hooks.ts, use-collections.hooks.ts,
    // use-collection-entry-editor.hooks.ts, use-new-content-type-dialog.hooks.ts) — these never got translated during the JSX-only pass since they
    // live in `.hooks.ts` files.
    "failed to load entries": "no se pudieron cargar las entradas",
    "failed to load content types": "no se pudieron cargar los tipos de contenido",
    "failed to load entry": "no se pudo cargar la entrada",
    "save failed": "no se pudo guardar",
    "Fix the invalid JSON before saving.": "Corrige el JSON no válido antes de guardar.",
    "Failed to create content type": "No se pudo crear el tipo de contenido",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "La clave debe comenzar con una letra minúscula y contener solo letras minúsculas, dígitos y guiones bajos (máx. 64 caracteres).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "El nombre del campo debe comenzar con una letra minúscula y contener solo letras minúsculas, dígitos y guiones bajos.",
    "Label is required.": "La etiqueta es obligatoria.",
    "At least one field is required.": "Se requiere al menos un campo.",
    "Failed to update fields": "No se pudieron actualizar los campos",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Insertar", "Copy embed code": "Copiar código de inserción", Copied: "Copiado" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Cargando entradas…", 'Unknown content type "{contentTypeKey}".': 'Tipo de contenido desconocido "{contentTypeKey}".', "Entry slug": "Slug de la entrada", "Loading entry…": "Cargando entrada…", "Entry not found.": "No se encontró la entrada.", Formatting: "Formato", "Choose only the fields you need to filter or sort by.": "Elige solo los campos que necesitas para filtrar u ordenar.", "e.g. {example}": "p. ej., {example}", "e.g. Recipe": "p. ej., Receta", "Remove this field from the new content type": "Quitar este campo del nuevo tipo de contenido", "Remove this field from this content type": "Quitar este campo de este tipo de contenido", "Loading content types…": "Cargando tipos de contenido…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
