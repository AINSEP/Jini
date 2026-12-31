
export const COLLECTIONS_LIST_I18N = {
    Content: "Inhalt",
    Collections: "Sammlungen",
    "Content types you define, each with its own set of entries.":
      "Von Ihnen definierte Inhaltstypen, jeweils mit einem eigenen Satz von Einträgen.",
    "New content type": "Neuer Inhaltstyp",
    Key: "Schlüssel",
    Fields: "Felder",
    "Queryable fields": "Abfragbare Felder",
    Entries: "Einträge",
    "Manage entries": "Einträge verwalten",
    "No Collections yet.": "Noch keine Sammlungen.",
    "Create your first content type to start adding entries.":
      "Erstellen Sie Ihren ersten Inhaltstyp, um mit dem Hinzufügen von Einträgen zu beginnen.",
    Deprecate: "Als veraltet markieren",
    Delete: "Endgültig löschen",
    Reactivate: "Reaktivieren",
    "Deprecate content type": "Inhaltstyp als veraltet markieren",
    "Delete content type": "Inhaltstyp endgültig löschen",
    "Actions for content type \"{label}\"": "Aktionen für Inhaltstyp \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "Feld",
    Required: "Erforderlich",
    "Use for filtering and sorting": "Zum Filtern und Sortieren verwenden",
    "Remove field": "Feld entfernen",
    "Add field": "Feld hinzufügen",
    "Create content type": "Inhaltstyp erstellen",
    "Edit fields —": "Felder bearbeiten —",
    "Save fields": "Felder speichern",
    "Edit fields": "Felder bearbeiten",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "Alle \"{label}\"-Einträge in dieser Sammlung.",
    "New entry": "Neuer Eintrag",
    "No entries yet in {label}.": "Noch keine Einträge in {label}.",
    "Edit {label} entry": "{label}-Eintrag bearbeiten",
    "New {label} entry": "Neuer {label}-Eintrag",
    "Update this entry's title, fields, and body.": "Aktualisieren Sie Titel, Felder und Inhalt dieses Eintrags.",
    "Entry title": "Eintragstitel",
    Publish: "Veröffentlichen",
    Unpublish: "Veröffentlichung aufheben",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "Einträge konnten nicht geladen werden",
    "failed to load content types": "Inhaltstypen konnten nicht geladen werden",
    "failed to load entry": "Eintrag konnte nicht geladen werden",
    "save failed": "Speichern fehlgeschlagen",
    "Fix the invalid JSON before saving.": "Beheben Sie das ungültige JSON, bevor Sie speichern.",
    "Failed to create content type": "Inhaltstyp konnte nicht erstellt werden",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "Der Schlüssel muss mit einem Kleinbuchstaben beginnen und darf nur Kleinbuchstaben, Ziffern und Unterstriche enthalten (max. 64 Zeichen).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "Der Feldname muss mit einem Kleinbuchstaben beginnen und darf nur Kleinbuchstaben, Ziffern und Unterstriche enthalten.",
    "Label is required.": "Eine Bezeichnung ist erforderlich.",
    "At least one field is required.": "Mindestens ein Feld ist erforderlich.",
    "Failed to update fields": "Felder konnten nicht aktualisiert werden",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Einbetten", "Copy embed code": "Einbettungscode kopieren", Copied: "Kopiert" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Einträge werden geladen…", 'Unknown content type "{contentTypeKey}".': 'Unbekannter Inhaltstyp "{contentTypeKey}".', "Entry slug": "Eintrags-Slug", "Loading entry…": "Eintrag wird geladen…", "Entry not found.": "Eintrag nicht gefunden.", Formatting: "Formatierung", "Choose only the fields you need to filter or sort by.": "Wählen Sie nur die Felder aus, nach denen Sie filtern oder sortieren müssen.", "e.g. {example}": "z. B. {example}", "e.g. Recipe": "z. B. Rezept", "Remove this field from the new content type": "Dieses Feld aus dem neuen Inhaltstyp entfernen", "Remove this field from this content type": "Dieses Feld aus diesem Inhaltstyp entfernen", "Loading content types…": "Inhaltstypen werden geladen…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
