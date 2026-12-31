
export const MENUS_LIST_I18N = {
    "Loading menus…": "Ładowanie menu…",
    "Build navigation menus for your theme's header and footer.":
      "Twórz menu nawigacyjne dla nagłówka i stopki motywu.",
    Content: "Treść",
    Menus: "Menu",
    "Add New": "Dodaj nowe",
    "No menus yet.": "Brak menu.",
    "Create your first menu to get started.": "Utwórz swoje pierwsze menu, aby zacząć.",
    Actions: "Akcje",
    "Move to trash?": "Przenieść do kosza?",
    "Move to trash": "Przenieś do kosza",
    'Move "{title}" to trash?': "Przenieść \"{title}\" do kosza?",
    "This item changed since you loaded it. Reload and try again.": "Ten element zmienił się od czasu wczytania. Odśwież i spróbuj ponownie.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Ładowanie menu…",
    "Menu slug": "Slug menu",
    Back: "Wstecz",
    "New menu": "Nowe menu",
    "Edit menu": "Edytuj menu",
    "Build this menu's items and where each one links to.":
      "Utwórz pozycje tego menu i określ, dokąd każda z nich prowadzi.",
    "Menu title": "Tytuł menu",
    URL: "URL",
    Route: "Trasa",
    Entry: "Wpis",
    Term: "Termin",
    "+ child": "+ podrzędny",
    "+ Add item": "+ Dodaj pozycję",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "To menu zmieniło się w trakcie edycji. Twoje zmiany nadal tu są. Skopiuj je przed przeładowaniem.",
    "This menu is no longer available. Copy your edits before leaving.": "To menu nie jest już dostępne. Skopiuj swoje zmiany przed wyjściem.",
    "failed to load menu": "nie udało się wczytać menu",
    "Remove \"{label}\"? This will also remove {count} nested item.": "Usunąć „{label}”? Zostanie też usunięte elementów podrzędnych: {count}.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "Usunąć „{label}”? Zostanie też usunięte elementów podrzędnych: {count}.",
    "this item": "ten element",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Nazwa trasy",
    "route name": "nazwa trasy",
    "Entry ID": "ID wpisu",
    "entry id": "id wpisu",
    "Term ID": "ID terminu",
    "term id": "id terminu",
    "Taxonomy": "Taksonomia",
    "taxonomy": "taksonomia",
    "Item label": "Etykieta pozycji",
    "Link type": "Typ linku",
    "Move up": "Przenieś w górę",
    "Move item up": "Przenieś pozycję w górę",
    "Move down": "Przenieś w dół",
    "Move item down": "Przenieś pozycję w dół",
    "Add child item": "Dodaj pozycję podrzędną",
    "Remove item": "Usuń pozycję",
    "Choose a parent": "Wybierz pozycję nadrzędną",
    "Move to parent": "Przenieś pod pozycję nadrzędną",
    "Move to top level": "Przenieś na najwyższy poziom",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "Kopiuj kod HTML do osadzenia",
    Options: "Opcje",
    HTML: "HTML",
    "Menu HTML": "HTML menu",
    "Menu editor mode": "Tryb edytora menu",
    "Copied!": "Skopiowano!",
    "Could not copy embed": "Nie udało się skopiować kodu osadzenia",
    Advanced: "Zaawansowane",
    "CSS class": "Klasa CSS",
    Icon: "Ikona",
    Description: "Opis",
    "Link rel": "Atrybut rel linku",
    "Open in new tab": "Otwórz w nowej karcie",
  };

export const PAGE_LINK_COPY = ["Strona","Wybierz stronę…","Strona nieopublikowana"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
