
export const MENUS_LIST_I18N = {
    "Loading menus…": "Menüs werden geladen…",
    "Build navigation menus for your theme's header and footer.":
      "Erstellen Sie Navigationsmenüs für Kopf- und Fußzeile Ihres Themes.",
    Content: "Inhalt",
    Menus: "Menüs",
    "Add New": "Neu hinzufügen",
    "No menus yet.": "Noch keine Menüs.",
    "Create your first menu to get started.": "Erstellen Sie Ihr erstes Menü, um loszulegen.",
    Actions: "Aktionen",
    "Move to trash?": "In den Papierkorb verschieben?",
    "Move to trash": "In den Papierkorb verschieben",
    'Move "{title}" to trash?': "„{title}“ in den Papierkorb verschieben?",
    "This item changed since you loaded it. Reload and try again.": "Dieses Element hat sich seit dem Laden geändert. Aktualisieren Sie die Seite und versuchen Sie es erneut.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Menü wird geladen…",
    "Menu slug": "Menü-Kennung",
    Back: "Zurück",
    "New menu": "Neues Menü",
    "Edit menu": "Menü bearbeiten",
    "Build this menu's items and where each one links to.":
      "Erstellen Sie die Einträge dieses Menüs und legen Sie fest, wohin sie verlinken.",
    "Menu title": "Menütitel",
    URL: "URL",
    Route: "Route",
    Entry: "Eintrag",
    Term: "Begriff",
    "+ child": "+ Unterelement",
    "+ Add item": "+ Element hinzufügen",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "Dieses Menü wurde geändert, während Sie es bearbeitet haben. Ihre Änderungen sind noch da. Kopieren Sie sie vor dem Neuladen.",
    "This menu is no longer available. Copy your edits before leaving.": "Dieses Menü ist nicht mehr verfügbar. Kopieren Sie Ihre Änderungen, bevor Sie die Seite verlassen.",
    "failed to load menu": "Menü konnte nicht geladen werden",
    "Remove \"{label}\"? This will also remove {count} nested item.": "„{label}“ entfernen? Dabei wird auch {count} untergeordnetes Element entfernt.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "„{label}“ entfernen? Dabei werden auch {count} untergeordnete Elemente entfernt.",
    "this item": "dieses Element",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Routenname",
    "route name": "Routenname",
    "Entry ID": "Eintrags-ID",
    "entry id": "Eintrags-ID",
    "Term ID": "Begriffs-ID",
    "term id": "Begriffs-ID",
    "Taxonomy": "Taxonomie",
    "taxonomy": "Taxonomie",
    "Item label": "Beschriftung des Elements",
    "Link type": "Linktyp",
    "Move up": "Nach oben verschieben",
    "Move item up": "Element nach oben verschieben",
    "Move down": "Nach unten verschieben",
    "Move item down": "Element nach unten verschieben",
    "Add child item": "Unterelement hinzufügen",
    "Remove item": "Element entfernen",
    "Choose a parent": "Übergeordnetes Element wählen",
    "Move to parent": "Unter Element verschieben",
    "Move to top level": "Auf die oberste Ebene verschieben",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "HTML-Einbettung kopieren",
    Options: "Optionen",
    HTML: "HTML",
    "Menu HTML": "Menü-HTML",
    "Menu editor mode": "Modus des Menüeditors",
    "Copied!": "Kopiert!",
    "Could not copy embed": "Einbettung konnte nicht kopiert werden",
    Advanced: "Erweitert",
    "CSS class": "CSS-Klasse",
    Icon: "Symbol",
    Description: "Beschreibung",
    "Link rel": "Link-rel-Attribut",
    "Open in new tab": "In neuem Tab öffnen",
  };

export const PAGE_LINK_COPY = ["Seite","Seite auswählen…","Seite nicht veröffentlicht"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
