import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Attributo", "e.g. Enter your work email": "es. Inserisci la tua e-mail di lavoro", "Existing fields cannot be removed once created": "I campi esistenti non possono essere rimossi dopo la creazione", "Loading submission…": "Caricamento dell’invio…", "Loading submissions…": "Caricamento degli invii…", "Form sections": "Sezioni del modulo", "Loading form…": "Caricamento del modulo…", "Loading forms…": "Caricamento dei moduli…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Campo sconosciuto",

    "Created / Updated": "Creato / Aggiornato",
    "Created {created} · Updated {updated}": "Creato {created} · Aggiornato {updated}",
    "Created {date}": "Creato {date}",
    "Updated {date}": "Aggiornato {date}",
    "Builder": "Generatore",
    "HTML": "HTML",
    "Form authoring mode": "Modalità di creazione del modulo",
    "Form HTML": "HTML del modulo",
    "Copy HTML embed": "Copia codice HTML da incorporare",
    "Copied!": "Copiato!",
    "Could not copy embed": "Impossibile copiare il codice da incorporare",
    "Send": "Invia",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "Questo modulo è cambiato da quando l'hai aperto. Ricaricalo per vedere la versione più recente.",
    "Reload form": "Ricarica modulo",
    "Reloading discards your unsaved changes.": "Ricaricando, le modifiche non salvate andranno perse.",
    "Create form": "Crea modulo",
    Form: "Modulo",
    "Configure a new form's fields.": "Configura i campi di un nuovo modulo.",
    "Configure this form's fields, or review its submissions.": "Configura i campi di questo modulo, oppure controlla i suoi invii.",
    Submissions: "Invii",
    "Back to forms": "Torna ai moduli",
    "Actions for form \"{name}\"": "Azioni per il modulo \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "Spostare nel cestino?",
    "Move to trash": "Sposta nel cestino",
    Move: "Sposta",
    "to trash? It will disappear from the site and from this list.": "nel cestino? Scomparirà dal sito e da questo elenco.",
    "Field attributes —": "Attributi del campo —",
    "CSS classes": "Classi CSS",
    "HTML attributes": "Attributi HTML",
    Value: "Valore",
    Remove: "Rimuovi",
    "Add attribute": "Aggiungi attributo",
    ID: "ID",
    Type: "Tipo",
    Req: "Obbl.",
    "Max length": "Lunghezza max",
    "Add field": "Aggiungi campo",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Testo breve", "Paragrafo", "Email", "Telefono", "Indirizzo web", "Numero", "Cursore", "Data", "Ora", "Data e ora",
    "Menu a discesa", "Elenco a scelta multipla", "Pulsanti di opzione", "Casella di controllo", "Caselle di controllo", "Interruttore", "Caricamento file", "Valore nascosto",
    "Testo", "Scelte", "Numeri e date", "Altro",
    "Impostazioni campo —", "Impostazioni del campo \"{name}\"", "Classi CSS e attributi HTML", "Obbligatorio", "Impostazioni", "Testo segnaposto",
    "Testo di aiuto", "Mostrato sotto il campo e letto dagli screen reader.", "Opzioni",
    "L’etichetta è ciò che vedono i visitatori. Il valore è ciò che l’invio salva; segue l’etichetta finché non lo modifichi.",
    "Etichetta opzione {n}", "Valore opzione {n}", "Opzione {n} selezionata per impostazione predefinita", "Sposta su l’opzione {n}", "Sposta giù l’opzione {n}", "Rimuovi opzione {n}", "Aggiungi opzione",
    "Predefinito", "Selezionata per impostazione predefinita", "Nessuno", "Lunghezza", "Lunghezza minima", "Min", "Max", "Schema",
    "Facoltativo. L’intera risposta deve corrispondere, ad es. [0-9]+ solo per cifre. Gruppi, | e più di una ripetizione non sono supportati.",
    "Intervallo", "Passo", "File", "Lascia tutto deselezionato per accettare ogni tipo sicuro: immagini, video e PDF.", "Immagini", "Video", "PDF", "Dimensione max (MB)",
    "La lunghezza deve essere un numero intero.", "Il minimo non può superare il massimo.", "Questo schema non è supportato.", "Inserisci numeri per min, max e passo.",
    "Il passo deve essere maggiore di 0.", "Aggiungi almeno un’opzione.", "Ogni opzione richiede un’etichetta e un valore univoco.", "Il valore predefinito deve essere un numero.", "La dimensione max è 10 MB.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["Scartare le modifiche non salvate?", "Le modifiche a questo modulo non sono state salvate.", "Scarta modifiche", "Continua a modificare",
    "Le classi sono libere, ad es. Tailwind md:col-span-2. I nomi degli attributi devono essere aria-*, data-* o un attributo di layout sicuro; i gestori di eventi come onclick vengono rifiutati."];

export const FORMS_LIST_I18N = {
    Back: "Indietro",
    Content: "Contenuto",
    Forms: "Moduli",
    "Manage the forms embedded across the site and their submissions.": "Gestisci i moduli incorporati nel sito e i relativi invii.",
    "New form": "Nuovo modulo",
    "No forms yet.": "Ancora nessun modulo.",
    "Create your first form to start collecting submissions.": "Crea il tuo primo modulo per iniziare a raccogliere invii.",
    Slug: "Slug",
    Fields: "Campi",
    Notify: "Notifica",
    off: "disattivato",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Dove arrivano le risposte",
    "Caricamento dei provider di moduli…",
    "Le risposte vengono salvate nella posta in arrivo di questo sito.",
    "Le risposte vengono controllate in base ai campi del modulo.",
    "La protezione antispam è attiva.",
    "Bot e invii ripetuti vengono bloccati. Per impostazione predefinita un visitatore può inviare un modulo fino a 5 volte al minuto, e non prima di 1 secondo dopo averlo aperto.",
    "Le pagine esportate potrebbero essere meno protette. Se scrivi il tuo codice di incorporamento, mantieni i campi nascosti dell’HTML copiato.",
    "Se cambi questa scelta, i campi e le risposte precedenti vengono conservati. Poi pubblica di nuovo ogni pagina che mostra questo modulo.",
    "Questo modulo non può raccogliere risposte perché il suo provider di moduli è disattivato o non funziona. Attiva il relativo plugin in Plugin o scegli un altro provider. La selezione salvata viene conservata e le altre modifiche continuano a essere salvate.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "Torna agli invii",
    "Submitted at": "Inviato il",
    "Schema hash": "Hash dello schema",
    "Technical details": "Dettagli tecnici",
    "Source IP": "IP di origine",
    "Delete submission": "Elimina invio",
    "Confirm delete": "Conferma eliminazione",
    "Delete permanently?": "Eliminare definitivamente?",
    "This cannot be undone.": "Questa azione non può essere annullata.",
    "It will disappear from this list. You can restore it from the Trash.": "Scomparirà da questo elenco. Puoi ripristinarla dal Cestino.",
    View: "Visualizza",
    "Load more": "Carica altro",
    "Loading…": "Caricamento…",
    "No submissions yet.": "Ancora nessun invio.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "it": FIELD_SETTINGS_TRANSLATIONS } })["it"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "it": FORMS_LEAVE_GUARD_TRANSLATIONS } })["it"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "it": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["it"],
};
