
export const MEDIA_ADDONS_I18N = {
    Close: "Chiudi", "Previous asset": "Risorsa precedente", "Next asset": "Risorsa successiva", Media: "Media", "Loading media…": "Caricamento dei media…", "Remote image URL": "URL dell’immagine remota", "Import from URL": "Importa da URL", "Importing…": "Importazione…", "Imported image alt text (optional)": "Testo alternativo dell’immagine importata (facoltativo)", "Could not import media.": "Impossibile importare il contenuto multimediale.",
    "Created by": "Creato da", Unknown: "Sconosciuto", Provider: "Fornitore", Model: "Modello", "Upload image": "Carica immagine", Import: "Importa", "Enter an https:// image URL.": "Inserisci un URL immagine https://.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "Gli elementi spostati ora nel cestino vengono eliminati definitivamente dopo {days} giorni. Quelli precedenti mantengono la data indicata nella loro riga.", "Kept until deleted": "Conservato fino all’eliminazione", "{days} days left": "Restano {days} giorni", "Trash is empty.": "Il cestino è vuoto.", "Media you trash appears here.": "I contenuti multimediali spostati nel cestino appaiono qui.", Restore: "Ripristina", "failed to restore": "impossibile ripristinare", "Long image": "Immagine lunga",
    "That media item wasn't found.": "Questo elemento multimediale non è stato trovato.", "Extra large": "Molto grande", "Size": "Dimensione", "Small": "Piccola", "Medium": "Media", "Large": "Grande", "Upload video": "Carica video", "Upload image or video": "Carica immagine o video",
    "Video captions": "Sottotitoli del video", "WebVTT file": "File WebVTT", "No captions": "Nessun sottotitolo", "Could not load caption files.": "Impossibile caricare i file dei sottotitoli.", "Caption language": "Lingua dei sottotitoli", "Caption label": "Etichetta dei sottotitoli", "This file is too large to upload here. The limit is {limit} MiB.": "Questo file è troppo grande per essere caricato qui. Il limite è di {limit} MiB.", "more media could not be loaded": "impossibile caricare altri contenuti multimediali",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "Eliminare definitivamente?",
    "Delete permanently": "Elimina definitivamente",
    "Permanently delete": "Eliminare definitivamente",
    "This cannot be undone.": "Questa azione non può essere annullata.",
    "Close editing": "Chiudi modifica",
    "Edit metadata": "Modifica metadati",
    Trash: "Cestino",
    Edit: "Modifica",
    Replace: "Sostituisci",
    Remove: "Rimuovi",
    "Media unavailable": "Contenuto multimediale non disponibile",
    "Broken media reference": "Riferimento multimediale non valido",
    "Edit this instance": "Modifica questa istanza",
    "Actions for \"{title}\"": "Azioni per \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "Modifica in corso",
    Title: "Titolo",
    Alt: "Alt",
    Slug: "Slug",
    Caption: "Didascalia",
    Credit: "Credito",
    "Width (px)": "Larghezza (px)",
    "Height (px)": "Altezza (px)",
    "CSS class (optional)": "Classe CSS (facoltativa)",
    "File URL": "URL del file",
    "Embed code": "Codice di incorporamento",
    sha256: "sha256",
    Copied: "Copiato",
    Copy: "Copia",
    "Saving…": "Salvataggio…",
    Save: "Salva",
    Cancel: "Annulla",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "Seleziona {title}",
    "{count} selected": "{count} selezionati",
    "Move to Trash": "Sposta nel cestino",
    "failed to load media": "impossibile caricare il contenuto multimediale",
    "upload failed": "caricamento non riuscito",
    "delete failed": "eliminazione non riuscita",
    "failed to save media metadata": "impossibile salvare i metadati del contenuto multimediale",
    "Drop the file to upload": "Rilascia il file per caricarlo",
    "This file type can't be uploaded here.": "Questo tipo di file non può essere caricato qui.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "Attributi HTML (facoltativo)",
    "Event handler attributes like '{attribute}' are not allowed.": "Gli attributi gestori di eventi come '{attribute}' non sono consentiti.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' non può usare un valore javascript:.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' non può usare un valore di stile non sicuro.",
    "Could not parse HTML attributes near '{fragment}'.": "Impossibile analizzare gli attributi HTML vicino a '{fragment}'.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' non è un attributo HTML consentito.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "Contenuti",
    "Upload and manage image and video assets used across the site.":
      "Carica e gestisci le risorse immagine e video usate in tutto il sito.",
    All: "Tutti",
    Images: "Immagini",
    Videos: "Video",
    "External Providers": "Provider esterni",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Ancora nessuna immagine.",
    "No videos yet.": "Ancora nessun video.",
    "Uploaded images appear here once you add them.": "Le immagini caricate appariranno qui.",
    "Uploaded videos appear here once you add them.": "I video caricati appariranno qui.",
    "Some items have no detected type and aren't shown in this tab.": "Il tipo di alcuni elementi non è stato rilevato e non sono mostrati in questa scheda.",
    "You can find them on the All tab.": "Puoi trovarli nella scheda Tutti.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Ordina per",
    "Created (newest first)": "Creazione (più recente prima)",
    "Alphabetical (A–Z)": "Alfabetico (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "Modifica \"{title}\"",
    "View \"{title}\" larger": "Ingrandisci \"{title}\"",
    "native": "dimensioni originali",
    "failed to read file": "impossibile leggere il file",
    "File to upload": "File da caricare",
    "Choose file": "Scegli file",
    "No file chosen": "Nessun file selezionato",
    "Alt text (optional)": "Testo alternativo (facoltativo)",
    "Uploading…": "Caricamento…",
    Upload: "Carica",
    "No media uploaded yet.": "Nessun contenuto multimediale caricato ancora.",
    "Use Upload image above to add your first file.": "Usa Carica immagine qui sopra per aggiungere il tuo primo file.",
    "Preview not available": "Anteprima non disponibile",
    "Untitled asset": "Risorsa senza titolo",
    "Download original": "Scarica originale",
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
