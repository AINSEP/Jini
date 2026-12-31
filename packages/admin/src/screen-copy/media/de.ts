
export const MEDIA_ADDONS_I18N = {
    Close: "Schließen", "Previous asset": "Vorheriges Medium", "Next asset": "Nächstes Medium", Media: "Medien", "Loading media…": "Medien werden geladen…", "Remote image URL": "URL des entfernten Bildes", "Import from URL": "Von URL importieren", "Importing…": "Wird importiert…", "Imported image alt text (optional)": "Alt-Text des importierten Bildes (optional)", "Could not import media.": "Medium konnte nicht importiert werden.",
    "Created by": "Erstellt von", Unknown: "Unbekannt", Provider: "Anbieter", Model: "Modell", "Upload image": "Bild hochladen", Import: "Importieren", "Enter an https:// image URL.": "Gib eine https://-Bild-URL ein.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "Jetzt in den Papierkorb verschobene Elemente werden nach {days} Tagen endgültig gelöscht. Für früher gelöschte Elemente gilt weiterhin das Datum in ihrer Zeile.", "Kept until deleted": "Bleibt bis zum Löschen erhalten", "{days} days left": "Noch {days} Tage", "Trash is empty.": "Der Papierkorb ist leer.", "Media you trash appears here.": "Medien, die du in den Papierkorb verschiebst, erscheinen hier.", Restore: "Wiederherstellen", "failed to restore": "Wiederherstellen fehlgeschlagen", "Long image": "Langes Bild",
    "That media item wasn't found.": "Dieses Medium wurde nicht gefunden.", "Extra large": "Extragroß", "Size": "Größe", "Small": "Klein", "Medium": "Mittel", "Large": "Groß", "Upload video": "Video hochladen", "Upload image or video": "Bild oder Video hochladen",
    "Video captions": "Video-Untertitel", "WebVTT file": "WebVTT-Datei", "No captions": "Keine Untertitel", "Could not load caption files.": "Untertiteldateien konnten nicht geladen werden.", "Caption language": "Sprache der Untertitel", "Caption label": "Bezeichnung der Untertitel", "This file is too large to upload here. The limit is {limit} MiB.": "Diese Datei ist zu groß, um sie hier hochzuladen. Das Limit beträgt {limit} MiB.", "more media could not be loaded": "weitere Medien konnten nicht geladen werden",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "Endgültig löschen?",
    "Delete permanently": "Endgültig löschen",
    "Permanently delete": "Endgültig löschen",
    "This cannot be undone.": "Dies kann nicht rückgängig gemacht werden.",
    "Close editing": "Bearbeitung schließen",
    "Edit metadata": "Metadaten bearbeiten",
    Trash: "Papierkorb",
    Edit: "Bearbeiten",
    Replace: "Ersetzen",
    Remove: "Entfernen",
    "Media unavailable": "Medium nicht verfügbar",
    "Broken media reference": "Defekter Medienverweis",
    "Edit this instance": "Diese Instanz bearbeiten",
    "Actions for \"{title}\"": "Aktionen für \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "Bearbeiten",
    Title: "Titel",
    Alt: "Alt",
    Slug: "Slug",
    Caption: "Bildunterschrift",
    Credit: "Quelle",
    "Width (px)": "Breite (px)",
    "Height (px)": "Höhe (px)",
    "CSS class (optional)": "CSS-Klasse (optional)",
    "File URL": "Datei-URL",
    "Embed code": "Einbettungscode",
    sha256: "sha256",
    Copied: "Kopiert",
    Copy: "Kopieren",
    "Saving…": "Speichern…",
    Save: "Speichern",
    Cancel: "Abbrechen",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "{title} auswählen",
    "{count} selected": "{count} ausgewählt",
    "Move to Trash": "In den Papierkorb verschieben",
    "failed to load media": "Medien konnten nicht geladen werden",
    "upload failed": "Hochladen fehlgeschlagen",
    "delete failed": "Löschen fehlgeschlagen",
    "failed to save media metadata": "Medien-Metadaten konnten nicht gespeichert werden",
    "Drop the file to upload": "Datei zum Hochladen ablegen",
    "This file type can't be uploaded here.": "Dieser Dateityp kann hier nicht hochgeladen werden.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "HTML-Attribute (optional)",
    "Event handler attributes like '{attribute}' are not allowed.": "Event-Handler-Attribute wie '{attribute}' sind nicht erlaubt.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' darf keinen javascript:-Wert verwenden.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' darf keinen unsicheren Style-Wert verwenden.",
    "Could not parse HTML attributes near '{fragment}'.": "HTML-Attribute in der Nähe von '{fragment}' konnten nicht analysiert werden.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' ist kein zulässiges HTML-Attribut.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "Inhalt",
    "Upload and manage image and video assets used across the site.":
      "Lade Bild- und Video-Assets hoch und verwalte sie, die auf der gesamten Website verwendet werden.",
    All: "Alle",
    Images: "Bilder",
    Videos: "Videos",
    "External Providers": "Externe Anbieter",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Noch keine Bilder.",
    "No videos yet.": "Noch keine Videos.",
    "Uploaded images appear here once you add them.": "Hochgeladene Bilder erscheinen hier.",
    "Uploaded videos appear here once you add them.": "Hochgeladene Videos erscheinen hier.",
    "Some items have no detected type and aren't shown in this tab.": "Bei einigen Elementen wurde kein Typ erkannt; sie werden in diesem Tab nicht angezeigt.",
    "You can find them on the All tab.": "Sie finden sie im Tab „Alle“.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Sortieren nach",
    "Created (newest first)": "Erstellt (neueste zuerst)",
    "Alphabetical (A–Z)": "Alphabetisch (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "„{title}“ bearbeiten",
    "View \"{title}\" larger": "„{title}“ vergrößern",
    "native": "Originalgröße",
    "failed to read file": "Datei konnte nicht gelesen werden",
    "File to upload": "Hochzuladende Datei",
    "Choose file": "Datei auswählen",
    "No file chosen": "Keine Datei ausgewählt",
    "Alt text (optional)": "Alt-Text (optional)",
    "Uploading…": "Wird hochgeladen…",
    Upload: "Hochladen",
    "No media uploaded yet.": "Es wurden noch keine Medien hochgeladen.",
    "Use Upload image above to add your first file.": "Nutze oben „Bild hochladen“, um deine erste Datei hinzuzufügen.",
    "Preview not available": "Vorschau nicht verfügbar",
    "Untitled asset": "Unbenanntes Medium",
    "Download original": "Original herunterladen",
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
