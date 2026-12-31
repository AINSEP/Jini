import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Attribut", "e.g. Enter your work email": "z. B. Geben Sie Ihre geschäftliche E-Mail ein", "Existing fields cannot be removed once created": "Vorhandene Felder können nach der Erstellung nicht entfernt werden", "Loading submission…": "Einsendung wird geladen…", "Loading submissions…": "Einsendungen werden geladen…", "Form sections": "Formularbereiche", "Loading form…": "Formular wird geladen…", "Loading forms…": "Formulare werden geladen…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Unbekanntes Feld",

    "Created / Updated": "Erstellt / Aktualisiert",
    "Created {created} · Updated {updated}": "Erstellt {created} · Aktualisiert {updated}",
    "Created {date}": "Erstellt {date}",
    "Updated {date}": "Aktualisiert {date}",
    "Builder": "Baukasten",
    "HTML": "HTML",
    "Form authoring mode": "Formularbearbeitungsmodus",
    "Form HTML": "Formular-HTML",
    "Copy HTML embed": "HTML-Einbettung kopieren",
    "Copied!": "Kopiert!",
    "Could not copy embed": "Einbettung konnte nicht kopiert werden",
    "Send": "Senden",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "Dieses Formular wurde geändert, seit Sie es geöffnet haben. Laden Sie es neu, um die neueste Version zu sehen.",
    "Reload form": "Formular neu laden",
    "Reloading discards your unsaved changes.": "Beim Neuladen gehen Ihre nicht gespeicherten Änderungen verloren.",
    "Create form": "Formular erstellen",
    Form: "Formular",
    "Configure a new form's fields.": "Konfigurieren Sie die Felder eines neuen Formulars.",
    "Configure this form's fields, or review its submissions.": "Konfigurieren Sie die Felder dieses Formulars, oder sehen Sie sich seine Einsendungen an.",
    Submissions: "Einsendungen",
    "Back to forms": "Zurück zu den Formularen",
    "Actions for form \"{name}\"": "Aktionen für Formular \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "In den Papierkorb verschieben?",
    "Move to trash": "In den Papierkorb verschieben",
    Move: "Verschiebe",
    "to trash? It will disappear from the site and from this list.": "in den Papierkorb? Sie verschwindet von der Website und aus dieser Liste.",
    "Field attributes —": "Feldattribute —",
    "CSS classes": "CSS-Klassen",
    "HTML attributes": "HTML-Attribute",
    Value: "Wert",
    Remove: "Entfernen",
    "Add attribute": "Attribut hinzufügen",
    ID: "ID",
    Type: "Typ",
    Req: "Pflicht",
    "Max length": "Max. Länge",
    "Add field": "Feld hinzufügen",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Kurztext", "Absatz", "E-Mail", "Telefon", "Webadresse", "Zahl", "Schieberegler", "Datum", "Uhrzeit", "Datum und Uhrzeit",
    "Dropdown", "Mehrfachauswahlliste", "Optionsfelder", "Kontrollkästchen", "Kontrollkästchen-Gruppe", "Schalter", "Datei-Upload", "Versteckter Wert",
    "Text", "Auswahl", "Zahlen und Daten", "Sonstiges",
    "Feldeinstellungen —", "Einstellungen für Feld „{name}“", "CSS-Klassen und HTML-Attribute", "Pflichtfeld", "Einstellungen", "Platzhalter",
    "Hilfetext", "Wird unter dem Feld angezeigt und von Screenreadern vorgelesen.", "Optionen",
    "Die Beschriftung sehen Besucher. Der Wert wird mit der Einsendung gespeichert; er folgt der Beschriftung, bis Sie ihn ändern.",
    "Beschriftung von Option {n}", "Wert von Option {n}", "Option {n} standardmäßig ausgewählt", "Option {n} nach oben", "Option {n} nach unten", "Option {n} entfernen", "Option hinzufügen",
    "Standard", "Standardmäßig aktiviert", "Keine", "Länge", "Mindestlänge", "Min.", "Max.", "Muster",
    "Optional. Die ganze Antwort muss passen, z. B. [0-9]+ nur für Ziffern. Gruppen, | und mehr als eine Wiederholung werden nicht unterstützt.",
    "Bereich", "Schrittweite", "Dateien", "Nichts ankreuzen, um alle sicheren Typen zu erlauben: Bilder, Video und PDF.", "Bilder", "Videos", "PDF", "Max. Größe (MB)",
    "Die Länge muss eine ganze Zahl sein.", "Das Minimum darf nicht über dem Maximum liegen.", "Dieses Muster wird nicht unterstützt.", "Geben Sie Zahlen für Min., Max. und Schrittweite ein.",
    "Die Schrittweite muss größer als 0 sein.", "Fügen Sie mindestens eine Option hinzu.", "Jede Option braucht eine Beschriftung und einen eindeutigen Wert.", "Der Standardwert muss eine Zahl sein.", "Die max. Größe beträgt 10 MB.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["Nicht gespeicherte Änderungen verwerfen?", "Ihre Änderungen an diesem Formular wurden nicht gespeichert.", "Änderungen verwerfen", "Weiter bearbeiten",
    "Klassen sind uneingeschränkt, z. B. Tailwind md:col-span-2. Attributnamen müssen aria-*, data-* oder ein sicheres Layout-Attribut sein; Ereignishandler wie onclick werden abgelehnt."];

export const FORMS_LIST_I18N = {
    Back: "Zurück",
    Content: "Inhalt",
    Forms: "Formulare",
    "Manage the forms embedded across the site and their submissions.":
      "Verwalten Sie die auf der Website eingebetteten Formulare und deren Einsendungen.",
    "New form": "Neues Formular",
    "No forms yet.": "Noch keine Formulare.",
    "Create your first form to start collecting submissions.":
      "Erstellen Sie Ihr erstes Formular, um mit dem Sammeln von Einsendungen zu beginnen.",
    Slug: "Slug",
    Fields: "Felder",
    Notify: "Benachrichtigen",
    off: "aus",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Wohin die Antworten gehen",
    "Formularanbieter werden geladen…",
    "Antworten werden im Posteingang dieser Website gespeichert.",
    "Antworten werden anhand Ihrer Formularfelder geprüft.",
    "Der Spamschutz ist aktiv.",
    "Bots und wiederholtes Absenden werden blockiert. Standardmäßig kann ein Besucher ein Formular bis zu 5-mal pro Minute absenden, frühestens 1 Sekunde nach dem Öffnen.",
    "Exportierte Seiten sind möglicherweise weniger geschützt. Wenn Sie eigenen Einbettungscode schreiben, behalten Sie die versteckten Felder aus dem kopierten HTML bei.",
    "Wenn Sie dies ändern, bleiben Ihre Felder und bisherigen Antworten erhalten. Veröffentlichen Sie danach jede Seite mit diesem Formular neu.",
    "Dieses Formular kann keine Antworten annehmen, weil sein Formularanbieter ausgeschaltet ist oder nicht funktioniert. Aktivieren Sie das Plugin unter Plugins oder wählen Sie einen anderen Anbieter. Ihre gespeicherte Auswahl bleibt erhalten, und andere Änderungen werden weiterhin gespeichert.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "Zurück zu den Einsendungen",
    "Submitted at": "Eingereicht am",
    "Schema hash": "Schema-Hash",
    "Technical details": "Technische Details",
    "Source IP": "Quell-IP",
    "Delete submission": "Einsendung löschen",
    "Confirm delete": "Löschen bestätigen",
    "Delete permanently?": "Endgültig löschen?",
    "This cannot be undone.": "Dies kann nicht rückgängig gemacht werden.",
    "It will disappear from this list. You can restore it from the Trash.": "Sie verschwindet aus dieser Liste. Du kannst sie aus dem Papierkorb wiederherstellen.",
    View: "Ansehen",
    "Load more": "Mehr laden",
    "Loading…": "Wird geladen…",
    "No submissions yet.": "Noch keine Einsendungen.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "de": FIELD_SETTINGS_TRANSLATIONS } })["de"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "de": FORMS_LEAVE_GUARD_TRANSLATIONS } })["de"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "de": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["de"],
};
