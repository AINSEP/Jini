
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Nie ma jeszcze taksonomii",
    "Copy HTML embed": "Kopiuj kod HTML do osadzenia",
    "Copied!": "Skopiowano!",
    "Could not copy embed": "Nie udało się skopiować kodu osadzenia",
    Content: "Treść",
    "Categories & Tags": "Kategorie i tagi",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "Organizuj treści za pomocą taksonomii i terminów — kategorii, tagów i dowolnej niestandardowej hierarchii, którą zdefiniujesz.",
    "New taxonomy": "Nowa taksonomia",
    "+ Add term": "+ Dodaj termin",
    "New term in {name}": "Nowy termin w {name}",
    "Term name": "Nazwa terminu",
    "(top level)": "(poziom najwyższy)",
    "Add term": "Dodaj termin",
    Hierarchical: "Hierarchiczna",
    "Create taxonomy": "Utwórz taksonomię",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "Połącz z innym terminem",
    "Choose a term…": "Wybierz termin…",
    "Planning…": "Planowanie…",
    "Plan merge": "Zaplanuj połączenie",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Spowoduje to przeniesienie {count} nakładających się przypisań treści do terminu docelowego i połączy",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "z nim. Potwierdzenie wygeneruje jednorazowy token wykonania — nic nie zostało jeszcze połączone.",
    "Confirming…": "Potwierdzanie…",
    "Confirm merge": "Potwierdź połączenie",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Potwierdzono. Wykonanie natychmiast połączy terminy — tej czynności nie można cofnąć.",
    "Merging…": "Łączenie…",
    "Execute merge": "Wykonaj połączenie",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "Nadrzędny",
    Version: "Wersja",
    Rename: "Zmień nazwę",
    "Delete term": "Usuń termin",
    "Delete taxonomy": "Usuń taksonomię",
    "Move to trash?": "Przenieść do kosza?",
    "Move to trash": "Przenieś do kosza",
    'Move "{name}" to trash?': "Przenieść \"{name}\" do kosza?",
    'Move "{name}" and its terms to trash?': "Przenieść \"{name}\" i jego terminy do kosza?",
    "No terms yet.": "Brak terminów.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "Nazwa jest wymagana.",
    "Failed to create taxonomy": "Nie udało się utworzyć taksonomii",
    "Failed to create term": "Nie udało się utworzyć terminu",
    "Renamed.": "Zmieniono nazwę.",
    "Failed to rename term": "Nie udało się zmienić nazwy terminu",
    "failed to load taxonomies": "nie udało się wczytać taksonomii",
    "Failed to delete term": "Nie udało się usunąć terminu",
    "Failed to delete taxonomy": "Nie udało się usunąć taksonomii",
    "Failed to plan the merge": "Nie udało się zaplanować połączenia",
    "Failed to confirm the merge": "Nie udało się potwierdzić połączenia",
    "Failed to execute the merge": "Nie udało się wykonać połączenia",
    "Actions for taxonomy \"{name}\"": "Działania dla taksonomii \"{name}\"",
    "Actions for term \"{name}\"": "Działania dla terminu \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Pokaż więcej", "Show less": "Pokaż mniej", "Search terms": "Szukaj terminów" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Wpisz nazwę i naciśnij Enter" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Zaznacz pasujące kategorie i tagi, a potem zapisz.", "Save categories & tags": "Zapisz kategorie i tagi", "Categories & tags saved.": "Zapisano kategorie i tagi.", "Failed to save categories & tags": "Nie udało się zapisać kategorii i tagów", "Loading categories & tags…": "Wczytywanie kategorii i tagów…", "Failed to load categories & tags": "Nie udało się wczytać kategorii i tagów" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
