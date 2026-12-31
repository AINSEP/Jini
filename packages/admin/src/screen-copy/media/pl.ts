
export const MEDIA_ADDONS_I18N = {
    Close: "Zamknij", "Previous asset": "Poprzedni zasób", "Next asset": "Następny zasób", Media: "Media", "Loading media…": "Ładowanie mediów…", "Remote image URL": "URL obrazu zdalnego", "Import from URL": "Importuj z URL", "Importing…": "Importowanie…", "Imported image alt text (optional)": "Tekst alternatywny importowanego obrazu (opcjonalnie)", "Could not import media.": "Nie udało się zaimportować multimediów.",
    "Created by": "Utworzone przez", Unknown: "Nieznane", Provider: "Dostawca", Model: "Model", "Upload image": "Prześlij obraz", Import: "Importuj", "Enter an https:// image URL.": "Wpisz adres URL obrazu https://.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "Elementy przeniesione teraz do kosza zostaną trwale usunięte po {days} dniach. Wcześniejsze elementy zachowują datę widoczną w ich wierszu.", "Kept until deleted": "Przechowywane do usunięcia", "{days} days left": "Pozostało {days} dni", "Trash is empty.": "Kosz jest pusty.", "Media you trash appears here.": "Multimedia przeniesione do kosza pojawią się tutaj.", Restore: "Przywróć", "failed to restore": "nie udało się przywrócić", "Long image": "Długi obraz",
    "That media item wasn't found.": "Nie znaleziono tego elementu multimediów.", "Extra large": "Bardzo duży", "Size": "Rozmiar", "Small": "Mały", "Medium": "Średni", "Large": "Duży", "Upload video": "Prześlij wideo", "Upload image or video": "Prześlij obraz lub wideo",
    "Video captions": "Napisy do filmu", "WebVTT file": "Plik WebVTT", "No captions": "Brak napisów", "Could not load caption files.": "Nie udało się wczytać plików z napisami.", "Caption language": "Język napisów", "Caption label": "Etykieta napisów", "This file is too large to upload here. The limit is {limit} MiB.": "Ten plik jest zbyt duży, aby go tu przesłać. Limit to {limit} MiB.", "more media could not be loaded": "nie udało się wczytać więcej multimediów",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "Usunąć trwale?",
    "Delete permanently": "Usuń trwale",
    "Permanently delete": "Usunąć trwale",
    "This cannot be undone.": "Tej operacji nie można cofnąć.",
    "Close editing": "Zamknij edycję",
    "Edit metadata": "Edytuj metadane",
    Trash: "Kosz",
    Edit: "Edytuj",
    Replace: "Zastąp",
    Remove: "Usuń",
    "Media unavailable": "Multimedia niedostępne",
    "Broken media reference": "Uszkodzone odwołanie do multimediów",
    "Edit this instance": "Edytuj to wystąpienie",
    "Actions for \"{title}\"": "Działania dla \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "Edytowanie",
    Title: "Tytuł",
    Alt: "Alt",
    Slug: "Slug",
    Caption: "Podpis",
    Credit: "Źródło",
    "Width (px)": "Szerokość (px)",
    "Height (px)": "Wysokość (px)",
    "CSS class (optional)": "Klasa CSS (opcjonalnie)",
    "File URL": "Adres URL pliku",
    "Embed code": "Kod osadzania",
    sha256: "sha256",
    Copied: "Skopiowano",
    Copy: "Kopiuj",
    "Saving…": "Zapisywanie…",
    Save: "Zapisz",
    Cancel: "Anuluj",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "Wybierz {title}",
    "{count} selected": "Wybrano: {count}",
    "Move to Trash": "Przenieś do kosza",
    "failed to load media": "nie udało się wczytać multimediów",
    "upload failed": "przesyłanie nie powiodło się",
    "delete failed": "usuwanie nie powiodło się",
    "failed to save media metadata": "nie udało się zapisać metadanych multimediów",
    "Drop the file to upload": "Upuść plik, aby go przesłać",
    "This file type can't be uploaded here.": "Tego typu pliku nie można tu przesłać.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "Atrybuty HTML (opcjonalnie)",
    "Event handler attributes like '{attribute}' are not allowed.": "Atrybuty obsługi zdarzeń, takie jak '{attribute}', są niedozwolone.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' nie może używać wartości javascript:.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' nie może używać niebezpiecznej wartości stylu.",
    "Could not parse HTML attributes near '{fragment}'.": "Nie można przeanalizować atrybutów HTML w pobliżu '{fragment}'.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' nie jest dozwolonym atrybutem HTML.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "Treść",
    "Upload and manage image and video assets used across the site.":
      "Przesyłaj i zarządzaj zasobami obrazów i wideo używanymi w całej witrynie.",
    All: "Wszystkie",
    Images: "Obrazy",
    Videos: "Filmy",
    "External Providers": "Zewnętrzni dostawcy",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Brak obrazów.",
    "No videos yet.": "Brak filmów.",
    "Uploaded images appear here once you add them.": "Przesłane obrazy pojawią się tutaj.",
    "Uploaded videos appear here once you add them.": "Przesłane filmy pojawią się tutaj.",
    "Some items have no detected type and aren't shown in this tab.": "Niektóre elementy nie mają wykrytego typu i nie są wyświetlane na tej karcie.",
    "You can find them on the All tab.": "Znajdziesz je na karcie Wszystkie.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Sortuj według",
    "Created (newest first)": "Utworzenia (najnowsze najpierw)",
    "Alphabetical (A–Z)": "Alfabetycznie (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "Edytuj „{title}”",
    "View \"{title}\" larger": "Powiększ „{title}”",
    "native": "oryginalny rozmiar",
    "failed to read file": "nie udało się odczytać pliku",
    "File to upload": "Plik do przesłania",
    "Choose file": "Wybierz plik",
    "No file chosen": "Nie wybrano pliku",
    "Alt text (optional)": "Tekst alternatywny (opcjonalnie)",
    "Uploading…": "Przesyłanie…",
    Upload: "Prześlij",
    "No media uploaded yet.": "Nie przesłano jeszcze żadnych multimediów.",
    "Use Upload image above to add your first file.": "Użyj przycisku Prześlij obraz powyżej, aby dodać pierwszy plik.",
    "Preview not available": "Podgląd niedostępny",
    "Untitled asset": "Zasób bez tytułu",
    "Download original": "Pobierz oryginał",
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
