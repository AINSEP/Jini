
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Noch keine Taxonomien",
    "Copy HTML embed": "HTML-Einbettung kopieren",
    "Copied!": "Kopiert!",
    "Could not copy embed": "Einbettung konnte nicht kopiert werden",
    Content: "Inhalt",
    "Categories & Tags": "Kategorien & Schlagwörter",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "Organisieren Sie Inhalte mit Taxonomien und Begriffen — Kategorien, Schlagwörter und jede von Ihnen definierte benutzerdefinierte Hierarchie.",
    "New taxonomy": "Neue Taxonomie",
    "+ Add term": "+ Begriff hinzufügen",
    "New term in {name}": "Neuer Begriff in {name}",
    "Term name": "Begriffsname",
    "(top level)": "(oberste Ebene)",
    "Add term": "Begriff hinzufügen",
    Hierarchical: "Hierarchisch",
    "Create taxonomy": "Taxonomie erstellen",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "In einen anderen Begriff zusammenführen",
    "Choose a term…": "Begriff wählen…",
    "Planning…": "Wird geplant…",
    "Plan merge": "Zusammenführung planen",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Dies verschiebt {count} sich überschneidende Inhaltszuweisung(en) auf den Zielbegriff und führt ihn mit",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "zusammen. Das Bestätigen erzeugt ein einmaliges Ausführungs-Token — noch wird nichts zusammengeführt.",
    "Confirming…": "Wird bestätigt…",
    "Confirm merge": "Zusammenführung bestätigen",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Bestätigt. Das Ausführen führt die Begriffe jetzt zusammen — dies kann nicht rückgängig gemacht werden.",
    "Merging…": "Wird zusammengeführt…",
    "Execute merge": "Zusammenführung ausführen",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "Übergeordnet",
    Version: "Version",
    Rename: "Umbenennen",
    "Delete term": "Begriff löschen",
    "Delete taxonomy": "Taxonomie löschen",
    "Move to trash?": "In den Papierkorb verschieben?",
    "Move to trash": "In den Papierkorb verschieben",
    'Move "{name}" to trash?': "„{name}“ in den Papierkorb verschieben?",
    'Move "{name}" and its terms to trash?': "„{name}“ und seine Begriffe in den Papierkorb verschieben?",
    "No terms yet.": "Noch keine Begriffe.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "Name ist erforderlich.",
    "Failed to create taxonomy": "Taxonomie konnte nicht erstellt werden",
    "Failed to create term": "Begriff konnte nicht erstellt werden",
    "Renamed.": "Umbenannt.",
    "Failed to rename term": "Begriff konnte nicht umbenannt werden",
    "failed to load taxonomies": "Taxonomien konnten nicht geladen werden",
    "Failed to delete term": "Begriff konnte nicht gelöscht werden",
    "Failed to delete taxonomy": "Taxonomie konnte nicht gelöscht werden",
    "Failed to plan the merge": "Zusammenführung konnte nicht geplant werden",
    "Failed to confirm the merge": "Zusammenführung konnte nicht bestätigt werden",
    "Failed to execute the merge": "Zusammenführung konnte nicht ausgeführt werden",
    "Actions for taxonomy \"{name}\"": "Aktionen für Taxonomie \"{name}\"",
    "Actions for term \"{name}\"": "Aktionen für Begriff \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Mehr anzeigen", "Show less": "Weniger anzeigen", "Search terms": "Begriffe suchen" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Namen eingeben, dann Eingabetaste drücken" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Passende Kategorien und Schlagwörter anhaken, dann speichern.", "Save categories & tags": "Kategorien & Schlagwörter speichern", "Categories & tags saved.": "Kategorien & Schlagwörter gespeichert.", "Failed to save categories & tags": "Kategorien & Schlagwörter konnten nicht gespeichert werden", "Loading categories & tags…": "Kategorien & Schlagwörter werden geladen…", "Failed to load categories & tags": "Kategorien & Schlagwörter konnten nicht geladen werden" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
