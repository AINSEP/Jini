
export const COLLECTIONS_LIST_I18N = {
    Content: "Tartalom",
    Collections: "Gyűjtemények",
    "Content types you define, each with its own set of entries.":
      "Az Ön által meghatározott tartalomtípusok, mindegyik saját bejegyzéskészlettel.",
    "New content type": "Új tartalomtípus",
    Key: "Kulcs",
    Fields: "Mezők",
    "Queryable fields": "Lekérdezhető mezők",
    Entries: "Bejegyzések",
    "Manage entries": "Bejegyzések kezelése",
    "No Collections yet.": "Még nincs gyűjtemény.",
    "Create your first content type to start adding entries.":
      "Hozza létre az első tartalomtípusát, hogy elkezdhessen bejegyzéseket hozzáadni.",
    Deprecate: "Megjelölés elavultként",
    Delete: "Végleges törlés",
    Reactivate: "Újraaktiválás",
    "Deprecate content type": "Tartalomtípus elavultként jelölése",
    "Delete content type": "Tartalomtípus végleges törlése",
    "Actions for content type \"{label}\"": "Műveletek: tartalomtípus \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "Mező",
    Required: "Kötelező",
    "Use for filtering and sorting": "Szűréshez és rendezéshez használható",
    "Remove field": "Mező eltávolítása",
    "Add field": "Mező hozzáadása",
    "Create content type": "Tartalomtípus létrehozása",
    "Edit fields —": "Mezők szerkesztése —",
    "Save fields": "Mezők mentése",
    "Edit fields": "Mezők szerkesztése",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "Az összes \"{label}\" bejegyzés ebben a gyűjteményben.",
    "New entry": "Új bejegyzés",
    "No entries yet in {label}.": "Még nincs bejegyzés itt: {label}.",
    "Edit {label} entry": "{label} bejegyzés szerkesztése",
    "New {label} entry": "Új {label} bejegyzés",
    "Update this entry's title, fields, and body.": "Frissítse a bejegyzés címét, mezőit és szövegét.",
    "Entry title": "Bejegyzés címe",
    Publish: "Közzététel",
    Unpublish: "Közzététel visszavonása",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "a bejegyzések betöltése sikertelen",
    "failed to load content types": "a tartalomtípusok betöltése sikertelen",
    "failed to load entry": "a bejegyzés betöltése sikertelen",
    "save failed": "a mentés sikertelen",
    "Fix the invalid JSON before saving.": "Javítsa ki az érvénytelen JSON-t mentés előtt.",
    "Failed to create content type": "Nem sikerült létrehozni a tartalomtípust",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "A kulcsnak kisbetűvel kell kezdődnie, és csak kisbetűket, számokat és aláhúzásjeleket tartalmazhat (legfeljebb 64 karakter).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "A mező nevének kisbetűvel kell kezdődnie, és csak kisbetűket, számokat és aláhúzásjeleket tartalmazhat.",
    "Label is required.": "A címke megadása kötelező.",
    "At least one field is required.": "Legalább egy mező megadása kötelező.",
    "Failed to update fields": "Nem sikerült frissíteni a mezőket",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Beágyazás", "Copy embed code": "Beágyazási kód másolása", Copied: "Másolva" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Bejegyzések betöltése…", 'Unknown content type "{contentTypeKey}".': 'Ismeretlen tartalomtípus: „{contentTypeKey}”.', "Entry slug": "Bejegyzés slugja", "Loading entry…": "Bejegyzés betöltése…", "Entry not found.": "A bejegyzés nem található.", Formatting: "Formázás", "Choose only the fields you need to filter or sort by.": "Csak a szűréshez vagy rendezéshez szükséges mezőket válassza ki.", "e.g. {example}": "pl. {example}", "e.g. Recipe": "pl. Recept", "Remove this field from the new content type": "Mező eltávolítása az új tartalomtípusból", "Remove this field from this content type": "Mező eltávolítása ebből a tartalomtípusból", "Loading content types…": "Tartalomtípusok betöltése…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
