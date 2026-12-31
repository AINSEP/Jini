
export const MENUS_LIST_I18N = {
    "Loading menus…": "Caricamento dei menu…",
    "Build navigation menus for your theme's header and footer.":
      "Crea menu di navigazione per l’intestazione e il piè di pagina del tuo tema.",
    Content: "Contenuto",
    Menus: "Menu",
    "Add New": "Aggiungi nuovo",
    "No menus yet.": "Ancora nessun menu.",
    "Create your first menu to get started.": "Crea il tuo primo menu per iniziare.",
    Actions: "Azioni",
    "Move to trash?": "Spostare nel cestino?",
    "Move to trash": "Sposta nel cestino",
    'Move "{title}" to trash?': "Spostare \"{title}\" nel cestino?",
    "This item changed since you loaded it. Reload and try again.": "Questo elemento è cambiato da quando lo hai caricato. Aggiorna e riprova.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Caricamento del menu…",
    "Menu slug": "Slug del menu",
    Back: "Indietro",
    "New menu": "Nuovo menu",
    "Edit menu": "Modifica menu",
    "Build this menu's items and where each one links to.": "Crea le voci di questo menu e definisci dove ciascuna reindirizza.",
    "Menu title": "Titolo del menu",
    URL: "URL",
    Route: "Percorso",
    Entry: "Voce",
    Term: "Termine",
    "+ child": "+ figlio",
    "+ Add item": "+ Aggiungi voce",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "Questo menu è cambiato mentre lo modificavi. Le tue modifiche sono ancora qui. Copiale prima di ricaricare.",
    "This menu is no longer available. Copy your edits before leaving.": "Questo menu non è più disponibile. Copia le modifiche prima di uscire.",
    "failed to load menu": "impossibile caricare il menu",
    "Remove \"{label}\"? This will also remove {count} nested item.": "Rimuovere \"{label}\"? Verrà rimosso anche {count} elemento annidato.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "Rimuovere \"{label}\"? Verranno rimossi anche {count} elementi annidati.",
    "this item": "questo elemento",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Nome della rotta",
    "route name": "nome della rotta",
    "Entry ID": "ID della voce",
    "entry id": "id della voce",
    "Term ID": "ID del termine",
    "term id": "id del termine",
    "Taxonomy": "Tassonomia",
    "taxonomy": "tassonomia",
    "Item label": "Etichetta dell’elemento",
    "Link type": "Tipo di collegamento",
    "Move up": "Sposta in alto",
    "Move item up": "Sposta l’elemento in alto",
    "Move down": "Sposta in basso",
    "Move item down": "Sposta l’elemento in basso",
    "Add child item": "Aggiungi elemento figlio",
    "Remove item": "Rimuovi elemento",
    "Choose a parent": "Scegli un elemento principale",
    "Move to parent": "Sposta sotto l’elemento",
    "Move to top level": "Sposta al primo livello",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "Copia codice HTML da incorporare",
    Options: "Opzioni",
    HTML: "HTML",
    "Menu HTML": "HTML del menu",
    "Menu editor mode": "Modalità dell'editor del menu",
    "Copied!": "Copiato!",
    "Could not copy embed": "Impossibile copiare il codice da incorporare",
    Advanced: "Avanzate",
    "CSS class": "Classe CSS",
    Icon: "Icona",
    Description: "Descrizione",
    "Link rel": "Attributo rel del link",
    "Open in new tab": "Apri in una nuova scheda",
  };

export const PAGE_LINK_COPY = ["Pagina","Scegli una pagina…","Pagina non pubblicata"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
