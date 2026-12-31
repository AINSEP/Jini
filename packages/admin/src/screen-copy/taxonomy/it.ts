
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Nessuna tassonomia ancora",
    "Copy HTML embed": "Copia codice HTML da incorporare",
    "Copied!": "Copiato!",
    "Could not copy embed": "Impossibile copiare il codice da incorporare",
    Content: "Contenuto",
    "Categories & Tags": "Categorie e tag",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "Organizza i contenuti con tassonomie e termini — categorie, tag e qualsiasi gerarchia personalizzata tu definisca.",
    "New taxonomy": "Nuova tassonomia",
    "+ Add term": "+ Aggiungi termine",
    "New term in {name}": "Nuovo termine in {name}",
    "Term name": "Nome del termine",
    "(top level)": "(livello superiore)",
    "Add term": "Aggiungi termine",
    Hierarchical: "Gerarchica",
    "Create taxonomy": "Crea tassonomia",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "Unisci a un altro termine",
    "Choose a term…": "Scegli un termine…",
    "Planning…": "Pianificazione…",
    "Plan merge": "Pianifica unione",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Questo sposterà {count} assegnazione/i di contenuto sovrapposta/e sul termine di destinazione e unirà",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "con esso. La conferma emette un token di esecuzione monouso — non è stato ancora unito nulla.",
    "Confirming…": "Conferma…",
    "Confirm merge": "Conferma unione",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Confermato. L'esecuzione unisce subito i termini — questa azione non può essere annullata.",
    "Merging…": "Unione…",
    "Execute merge": "Esegui unione",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "Superiore",
    Version: "Versione",
    Rename: "Rinomina",
    "Delete term": "Elimina termine",
    "Delete taxonomy": "Elimina tassonomia",
    "Move to trash?": "Spostare nel cestino?",
    "Move to trash": "Sposta nel cestino",
    'Move "{name}" to trash?': "Spostare \"{name}\" nel cestino?",
    'Move "{name}" and its terms to trash?': "Spostare \"{name}\" e i suoi termini nel cestino?",
    "No terms yet.": "Ancora nessun termine.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "Il nome è obbligatorio.",
    "Failed to create taxonomy": "Impossibile creare la tassonomia",
    "Failed to create term": "Impossibile creare il termine",
    "Renamed.": "Rinominato.",
    "Failed to rename term": "Impossibile rinominare il termine",
    "failed to load taxonomies": "impossibile caricare le tassonomie",
    "Failed to delete term": "Impossibile eliminare il termine",
    "Failed to delete taxonomy": "Impossibile eliminare la tassonomia",
    "Failed to plan the merge": "Impossibile pianificare l'unione",
    "Failed to confirm the merge": "Impossibile confermare l'unione",
    "Failed to execute the merge": "Impossibile eseguire l'unione",
    "Actions for taxonomy \"{name}\"": "Azioni per la tassonomia \"{name}\"",
    "Actions for term \"{name}\"": "Azioni per il termine \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Mostra altro", "Show less": "Mostra meno", "Search terms": "Cerca termini" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Digita un nome, poi premi Invio" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Seleziona le categorie e i tag pertinenti, poi salva.", "Save categories & tags": "Salva categorie e tag", "Categories & tags saved.": "Categorie e tag salvati.", "Failed to save categories & tags": "Impossibile salvare categorie e tag", "Loading categories & tags…": "Caricamento di categorie e tag…", "Failed to load categories & tags": "Impossibile caricare categorie e tag" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
