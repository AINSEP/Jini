import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Atrybut", "e.g. Enter your work email": "np. Wpisz służbowy e-mail", "Existing fields cannot be removed once created": "Istniejących pól nie można usunąć po utworzeniu", "Loading submission…": "Ładowanie zgłoszenia…", "Loading submissions…": "Ładowanie zgłoszeń…", "Form sections": "Sekcje formularza", "Loading form…": "Ładowanie formularza…", "Loading forms…": "Ładowanie formularzy…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Nieznane pole",

    "Created / Updated": "Utworzono / Zaktualizowano",
    "Created {created} · Updated {updated}": "Utworzono {created} · Zaktualizowano {updated}",
    "Created {date}": "Utworzono {date}",
    "Updated {date}": "Zaktualizowano {date}",
    "Builder": "Kreator",
    "HTML": "HTML",
    "Form authoring mode": "Tryb edycji formularza",
    "Form HTML": "HTML formularza",
    "Copy HTML embed": "Kopiuj kod HTML do osadzenia",
    "Copied!": "Skopiowano!",
    "Could not copy embed": "Nie udało się skopiować kodu osadzenia",
    "Send": "Wyślij",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "Ten formularz zmienił się od czasu jego otwarcia. Załaduj go ponownie, aby zobaczyć najnowszą wersję.",
    "Reload form": "Załaduj formularz ponownie",
    "Reloading discards your unsaved changes.": "Ponowne załadowanie odrzuci niezapisane zmiany.",
    "Create form": "Utwórz formularz",
    Form: "Formularz",
    "Configure a new form's fields.": "Skonfiguruj pola nowego formularza.",
    "Configure this form's fields, or review its submissions.": "Skonfiguruj pola tego formularza lub przejrzyj jego zgłoszenia.",
    Submissions: "Zgłoszenia",
    "Back to forms": "Wróć do formularzy",
    "Actions for form \"{name}\"": "Działania dla formularza \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "Przenieść do kosza?",
    "Move to trash": "Przenieś do kosza",
    Move: "Przenieś",
    "to trash? It will disappear from the site and from this list.": "do kosza? Zniknie z witryny i z tej listy.",
    "Field attributes —": "Atrybuty pola —",
    "CSS classes": "Klasy CSS",
    "HTML attributes": "Atrybuty HTML",
    Value: "Wartość",
    Remove: "Usuń",
    "Add attribute": "Dodaj atrybut",
    ID: "ID",
    Type: "Typ",
    Req: "Wymag.",
    "Max length": "Maks. długość",
    "Add field": "Dodaj pole",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Krótki tekst", "Akapit", "E-mail", "Telefon", "Adres strony", "Liczba", "Suwak", "Data", "Godzina", "Data i godzina",
    "Lista rozwijana", "Lista wielokrotnego wyboru", "Przyciski opcji", "Pole wyboru", "Pola wyboru", "Przełącznik", "Przesyłanie pliku", "Ukryta wartość",
    "Tekst", "Wybór", "Liczby i daty", "Inne",
    "Ustawienia pola —", "Ustawienia pola „{name}”", "Klasy CSS i atrybuty HTML", "Wymagane", "Ustawienia", "Tekst zastępczy",
    "Tekst pomocy", "Wyświetlany pod polem i odczytywany przez czytniki ekranu.", "Opcje",
    "Etykietę widzą odwiedzający. Wartość jest zapisywana w zgłoszeniu; podąża za etykietą, dopóki jej nie zmienisz.",
    "Etykieta opcji {n}", "Wartość opcji {n}", "Opcja {n} domyślnie zaznaczona", "Przenieś opcję {n} w górę", "Przenieś opcję {n} w dół", "Usuń opcję {n}", "Dodaj opcję",
    "Domyślnie", "Domyślnie zaznaczone", "Brak", "Długość", "Minimalna długość", "Min.", "Maks.", "Wzorzec",
    "Opcjonalnie. Cała odpowiedź musi pasować, np. [0-9]+ tylko dla cyfr. Grupy, | i więcej niż jedno powtórzenie nie są obsługiwane.",
    "Zakres", "Krok", "Pliki", "Nie zaznaczaj nic, aby przyjmować wszystkie bezpieczne typy: obrazy, wideo i PDF.", "Obrazy", "Filmy", "PDF", "Maks. rozmiar (MB)",
    "Długość musi być liczbą całkowitą.", "Minimum nie może być większe niż maksimum.", "Ten wzorzec nie jest obsługiwany.", "Wpisz liczby dla min., maks. i kroku.",
    "Krok musi być większy niż 0.", "Dodaj co najmniej jedną opcję.", "Każda opcja potrzebuje etykiety i unikalnej wartości.", "Wartość domyślna musi być liczbą.", "Maks. rozmiar to 10 MB.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["Odrzucić niezapisane zmiany?", "Zmiany w tym formularzu nie zostały zapisane.", "Odrzuć zmiany", "Edytuj dalej",
    "Klasy nie mają ograniczeń, np. Tailwind md:col-span-2. Nazwy atrybutów muszą być aria-*, data-* lub bezpiecznym atrybutem układu; procedury obsługi zdarzeń, takie jak onclick, są odrzucane."];

export const FORMS_LIST_I18N = {
    Back: "Wstecz",
    Content: "Treść",
    Forms: "Formularze",
    "Manage the forms embedded across the site and their submissions.":
      "Zarządzaj formularzami osadzonymi w witrynie oraz ich zgłoszeniami.",
    "New form": "Nowy formularz",
    "No forms yet.": "Brak formularzy.",
    "Create your first form to start collecting submissions.": "Utwórz swój pierwszy formularz, aby zacząć zbierać zgłoszenia.",
    Slug: "Slug",
    Fields: "Pola",
    Notify: "Powiadamiaj",
    off: "wył.",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Dokąd trafiają odpowiedzi",
    "Wczytywanie dostawców formularzy…",
    "Odpowiedzi są zapisywane w skrzynce odbiorczej tej witryny.",
    "Odpowiedzi są sprawdzane względem pól formularza.",
    "Ochrona przed spamem jest włączona.",
    "Boty i powtórne wysyłki są blokowane. Domyślnie odwiedzający może wysłać formularz do 5 razy na minutę, nie wcześniej niż 1 sekundę po jego otwarciu.",
    "Wyeksportowane strony mogą być słabiej chronione. Jeśli piszesz własny kod osadzania, zachowaj ukryte pola ze skopiowanego HTML.",
    "Jeśli to zmienisz, pola i wcześniejsze odpowiedzi zostaną zachowane. Następnie opublikuj ponownie każdą stronę z tym formularzem.",
    "Ten formularz nie może zbierać odpowiedzi, ponieważ jego dostawca formularzy jest wyłączony lub nie działa. Włącz jego wtyczkę w sekcji Wtyczki albo wybierz innego dostawcę. Zapisany wybór zostaje, a inne zmiany nadal się zapisują.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "Wróć do zgłoszeń",
    "Submitted at": "Wysłano",
    "Schema hash": "Skrót schematu",
    "Technical details": "Szczegóły techniczne",
    "Source IP": "IP źródłowe",
    "Delete submission": "Usuń zgłoszenie",
    "Confirm delete": "Potwierdź usunięcie",
    "Delete permanently?": "Usunąć trwale?",
    "This cannot be undone.": "Tej operacji nie można cofnąć.",
    "It will disappear from this list. You can restore it from the Trash.": "Zniknie z tej listy. Możesz ją przywrócić z Kosza.",
    View: "Wyświetl",
    "Load more": "Wczytaj więcej",
    "Loading…": "Wczytywanie…",
    "No submissions yet.": "Brak zgłoszeń.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "pl": FIELD_SETTINGS_TRANSLATIONS } })["pl"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "pl": FORMS_LEAVE_GUARD_TRANSLATIONS } })["pl"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "pl": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["pl"],
};
