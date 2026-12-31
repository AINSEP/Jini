
export const COLLECTIONS_LIST_I18N = {
    Content: "Treść",
    Collections: "Kolekcje",
    "Content types you define, each with its own set of entries.":
      "Definiowane przez Ciebie typy treści, każdy z własnym zestawem wpisów.",
    "New content type": "Nowy typ treści",
    Key: "Klucz",
    Fields: "Pola",
    "Queryable fields": "Pola z możliwością zapytań",
    Entries: "Wpisy",
    "Manage entries": "Zarządzaj wpisami",
    "No Collections yet.": "Brak kolekcji.",
    "Create your first content type to start adding entries.":
      "Utwórz swój pierwszy typ treści, aby zacząć dodawać wpisy.",
    Deprecate: "Oznacz jako przestarzałe",
    Delete: "Usuń na stałe",
    Reactivate: "Przywróć",
    "Deprecate content type": "Oznacz typ zawartości jako przestarzały",
    "Delete content type": "Usuń typ zawartości na stałe",
    "Actions for content type \"{label}\"": "Działania dla typu treści \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "Pole",
    Required: "Wymagane",
    "Use for filtering and sorting": "Użyj do filtrowania i sortowania",
    "Remove field": "Usuń pole",
    "Add field": "Dodaj pole",
    "Create content type": "Utwórz typ treści",
    "Edit fields —": "Edytuj pola —",
    "Save fields": "Zapisz pola",
    "Edit fields": "Edytuj pola",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "Wszystkie wpisy \"{label}\" w tej kolekcji.",
    "New entry": "Nowy wpis",
    "No entries yet in {label}.": "Brak wpisów w {label}.",
    "Edit {label} entry": "Edytuj wpis {label}",
    "New {label} entry": "Nowy wpis {label}",
    "Update this entry's title, fields, and body.": "Zaktualizuj tytuł, pola i treść tego wpisu.",
    "Entry title": "Tytuł wpisu",
    Publish: "Opublikuj",
    Unpublish: "Cofnij publikację",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "nie udało się wczytać wpisów",
    "failed to load content types": "nie udało się wczytać typów treści",
    "failed to load entry": "nie udało się wczytać wpisu",
    "save failed": "zapis nie powiódł się",
    "Fix the invalid JSON before saving.": "Popraw nieprawidłowy JSON przed zapisaniem.",
    "Failed to create content type": "Nie udało się utworzyć typu treści",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "Klucz musi zaczynać się małą literą i zawierać tylko małe litery, cyfry oraz podkreślenia (maks. 64 znaki).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "Nazwa pola musi zaczynać się małą literą i zawierać tylko małe litery, cyfry oraz podkreślenia.",
    "Label is required.": "Etykieta jest wymagana.",
    "At least one field is required.": "Wymagane jest co najmniej jedno pole.",
    "Failed to update fields": "Nie udało się zaktualizować pól",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Osadzanie", "Copy embed code": "Skopiuj kod umieszczenia", Copied: "Skopiowano" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Ładowanie wpisów…", 'Unknown content type "{contentTypeKey}".': 'Nieznany typ treści „{contentTypeKey}”.', "Entry slug": "Slug wpisu", "Loading entry…": "Ładowanie wpisu…", "Entry not found.": "Nie znaleziono wpisu.", Formatting: "Formatowanie", "Choose only the fields you need to filter or sort by.": "Wybierz tylko pola potrzebne do filtrowania lub sortowania.", "e.g. {example}": "np. {example}", "e.g. Recipe": "np. Przepis", "Remove this field from the new content type": "Usuń to pole z nowego typu treści", "Remove this field from this content type": "Usuń to pole z tego typu treści", "Loading content types…": "Ładowanie typów treści…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
