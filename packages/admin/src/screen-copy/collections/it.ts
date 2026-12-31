
export const COLLECTIONS_LIST_I18N = {
    Content: "Contenuto",
    Collections: "Raccolte",
    "Content types you define, each with its own set of entries.":
      "Tipi di contenuto definiti da te, ciascuno con il proprio insieme di voci.",
    "New content type": "Nuovo tipo di contenuto",
    Key: "Chiave",
    Fields: "Campi",
    "Queryable fields": "Campi interrogabili",
    Entries: "Voci",
    "Manage entries": "Gestisci voci",
    "No Collections yet.": "Ancora nessuna raccolta.",
    "Create your first content type to start adding entries.":
      "Crea il tuo primo tipo di contenuto per iniziare ad aggiungere voci.",
    Deprecate: "Contrassegna come obsoleto",
    Delete: "Elimina definitivamente",
    Reactivate: "Riattiva",
    "Deprecate content type": "Depreca tipo di contenuto",
    "Delete content type": "Elimina definitivamente il tipo di contenuto",
    "Actions for content type \"{label}\"": "Azioni per il tipo di contenuto \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "Campo",
    Required: "Obbligatorio",
    "Use for filtering and sorting": "Usa per filtrare e ordinare",
    "Remove field": "Rimuovi campo",
    "Add field": "Aggiungi campo",
    "Create content type": "Crea tipo di contenuto",
    "Edit fields —": "Modifica campi —",
    "Save fields": "Salva campi",
    "Edit fields": "Modifica campi",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "Tutte le voci \"{label}\" in questa raccolta.",
    "New entry": "Nuova voce",
    "No entries yet in {label}.": "Ancora nessuna voce in {label}.",
    "Edit {label} entry": "Modifica voce {label}",
    "New {label} entry": "Nuova voce {label}",
    "Update this entry's title, fields, and body.": "Aggiorna il titolo, i campi e il corpo di questa voce.",
    "Entry title": "Titolo della voce",
    Publish: "Pubblica",
    Unpublish: "Annulla pubblicazione",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "impossibile caricare le voci",
    "failed to load content types": "impossibile caricare i tipi di contenuto",
    "failed to load entry": "impossibile caricare la voce",
    "save failed": "salvataggio non riuscito",
    "Fix the invalid JSON before saving.": "Correggi il JSON non valido prima di salvare.",
    "Failed to create content type": "Impossibile creare il tipo di contenuto",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "La chiave deve iniziare con una lettera minuscola e contenere solo lettere minuscole, cifre e trattini bassi (max 64 caratteri).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "Il nome del campo deve iniziare con una lettera minuscola e contenere solo lettere minuscole, cifre e trattini bassi.",
    "Label is required.": "L'etichetta è obbligatoria.",
    "At least one field is required.": "È obbligatorio almeno un campo.",
    "Failed to update fields": "Impossibile aggiornare i campi",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Incorporamento", "Copy embed code": "Copia il codice di incorporamento", Copied: "Copiato" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Caricamento delle voci…", 'Unknown content type "{contentTypeKey}".': 'Tipo di contenuto sconosciuto "{contentTypeKey}".', "Entry slug": "Slug della voce", "Loading entry…": "Caricamento della voce…", "Entry not found.": "Voce non trovata.", Formatting: "Formattazione", "Choose only the fields you need to filter or sort by.": "Scegli solo i campi necessari per filtrare o ordinare.", "e.g. {example}": "ad es. {example}", "e.g. Recipe": "es. Ricetta", "Remove this field from the new content type": "Rimuovi questo campo dal nuovo tipo di contenuto", "Remove this field from this content type": "Rimuovi questo campo da questo tipo di contenuto", "Loading content types…": "Caricamento dei tipi di contenuto…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
