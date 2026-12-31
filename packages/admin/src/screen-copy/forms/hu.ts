import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Attribútum", "e.g. Enter your work email": "pl. Adja meg munkahelyi e-mail-címét", "Existing fields cannot be removed once created": "A meglévő mezők létrehozás után nem távolíthatók el", "Loading submission…": "Beküldés betöltése…", "Loading submissions…": "Beküldések betöltése…", "Form sections": "Űrlapszakaszok", "Loading form…": "Űrlap betöltése…", "Loading forms…": "Űrlapok betöltése…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Ismeretlen mező",

    "Created / Updated": "Létrehozva / Frissítve",
    "Created {created} · Updated {updated}": "Létrehozva {created} · Frissítve {updated}",
    "Created {date}": "Létrehozva {date}",
    "Updated {date}": "Frissítve {date}",
    "Builder": "Űrlapkészítő",
    "HTML": "HTML",
    "Form authoring mode": "Űrlapszerkesztési mód",
    "Form HTML": "Űrlap HTML-kódja",
    "Copy HTML embed": "HTML-beágyazás másolása",
    "Copied!": "Másolva!",
    "Could not copy embed": "A beágyazás másolása nem sikerült",
    "Send": "Küldés",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "Ez az űrlap megváltozott, mióta megnyitottad. Töltsd újra a legfrissebb változat megtekintéséhez.",
    "Reload form": "Űrlap újratöltése",
    "Reloading discards your unsaved changes.": "Az újratöltés elveti a nem mentett módosításokat.",
    "Create form": "Űrlap létrehozása",
    Form: "Űrlap",
    "Configure a new form's fields.": "Konfigurálja az új űrlap mezőit.",
    "Configure this form's fields, or review its submissions.": "Konfigurálja ennek az űrlapnak a mezőit, vagy tekintse át a beküldéseit.",
    Submissions: "Beküldések",
    "Back to forms": "Vissza az űrlapokhoz",
    "Actions for form \"{name}\"": "Műveletek: űrlap \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "Áthelyezed a kukába?",
    "Move to trash": "Áthelyezés a kukába",
    Move: "Áthelyezés",
    "to trash? It will disappear from the site and from this list.": "a kukába? Eltűnik a webhelyről és erről a listáról.",
    "Field attributes —": "Mezőattribútumok —",
    "CSS classes": "CSS-osztályok",
    "HTML attributes": "HTML-attribútumok",
    Value: "Érték",
    Remove: "Eltávolítás",
    "Add attribute": "Attribútum hozzáadása",
    ID: "Azonosító",
    Type: "Típus",
    Req: "Köt.",
    "Max length": "Max. hossz",
    "Add field": "Mező hozzáadása",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Rövid szöveg", "Bekezdés", "E-mail", "Telefon", "Webcím", "Szám", "Csúszka", "Dátum", "Idő", "Dátum és idő",
    "Legördülő lista", "Többválasztós lista", "Választógombok", "Jelölőnégyzet", "Jelölőnégyzetek", "Kapcsoló", "Fájlfeltöltés", "Rejtett érték",
    "Szöveg", "Választás", "Számok és dátumok", "Egyéb",
    "Mezőbeállítások —", "A(z) „{name}” mező beállításai", "CSS-osztályok és HTML-attribútumok", "Kötelező", "Beállítások", "Helyőrző",
    "Súgószöveg", "A mező alatt jelenik meg, és a képernyőolvasók felolvassák.", "Lehetőségek",
    "A címkét látják a látogatók. Az értéket menti a beküldés; követi a címkét, amíg át nem írja.",
    "{n}. lehetőség címkéje", "{n}. lehetőség értéke", "{n}. lehetőség alapértelmezetten kijelölve", "{n}. lehetőség feljebb", "{n}. lehetőség lejjebb", "{n}. lehetőség eltávolítása", "Lehetőség hozzáadása",
    "Alapértelmezett", "Alapértelmezetten bejelölve", "Nincs", "Hossz", "Minimális hossz", "Min.", "Max.", "Minta",
    "Nem kötelező. A teljes válasznak illeszkednie kell, pl. [0-9]+ csak számjegyekhez. Csoportok, | és egynél több ismétlés nem támogatott.",
    "Tartomány", "Lépésköz", "Fájlok", "Hagyja mindet üresen az összes biztonságos típus elfogadásához: képek, videó és PDF.", "Képek", "Videók", "PDF", "Max. méret (MB)",
    "A hossznak egész számnak kell lennie.", "A minimum nem lehet nagyobb a maximumnál.", "Ez a minta nem támogatott.", "Adjon meg számokat a min., max. és lépésköz értékhez.",
    "A lépésköznek 0-nál nagyobbnak kell lennie.", "Adjon hozzá legalább egy lehetőséget.", "Minden lehetőséghez címke és egyedi érték kell.", "Az alapértéknek számnak kell lennie.", "A max. méret 10 MB.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["Elveti a nem mentett módosításokat?", "Az űrlap módosításai nincsenek mentve.", "Módosítások elvetése", "Szerkesztés folytatása",
    "Az osztályok korlátozás nélküliek, pl. Tailwind md:col-span-2. Az attribútumnév aria-*, data-* vagy biztonságos elrendezési attribútum lehet; az eseménykezelőket, például az onclick-et, elutasítjuk."];

export const FORMS_LIST_I18N = {
    Back: "Vissza",
    Content: "Tartalom",
    Forms: "Űrlapok",
    "Manage the forms embedded across the site and their submissions.":
      "Kezelje a webhelyen beágyazott űrlapokat és azok beküldéseit.",
    "New form": "Új űrlap",
    "No forms yet.": "Még nincs űrlap.",
    "Create your first form to start collecting submissions.":
      "Hozza létre az első űrlapját a beküldések gyűjtésének megkezdéséhez.",
    Slug: "Slug",
    Fields: "Mezők",
    Notify: "Értesítés",
    off: "ki",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Hová kerülnek a válaszok",
    "Űrlapszolgáltatók betöltése…",
    "A válaszok a webhely beérkező mappájába kerülnek.",
    "A válaszokat az űrlap mezői alapján ellenőrzi a rendszer.",
    "A levélszemét elleni védelem be van kapcsolva.",
    "A botok és az ismételt beküldések tiltva vannak. Alapértelmezés szerint egy látogató percenként legfeljebb 5-ször küldheti el az űrlapot, leghamarabb 1 másodperccel a megnyitása után.",
    "Az exportált oldalak védelme gyengébb lehet. Ha saját beágyazási kódot ír, tartsa meg a másolt HTML rejtett mezőit.",
    "Ha ezt módosítja, a mezők és a korábbi válaszok megmaradnak. Ezután tegye közzé újra az űrlapot megjelenítő összes oldalt.",
    "Ez az űrlap nem tud válaszokat gyűjteni, mert az űrlapszolgáltatója ki van kapcsolva vagy hibázik. Engedélyezze a bővítményét a Bővítmények között, vagy válasszon másik szolgáltatót. A mentett választás megmarad, és a többi módosítás továbbra is menthető.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "Vissza a beküldésekhez",
    "Submitted at": "Beküldve",
    "Schema hash": "Séma hash",
    "Technical details": "Technikai részletek",
    "Source IP": "Forrás IP",
    "Delete submission": "Beküldés törlése",
    "Confirm delete": "Törlés megerősítése",
    "Delete permanently?": "Véglegesen törlöd?",
    "This cannot be undone.": "Ez nem vonható vissza.",
    "It will disappear from this list. You can restore it from the Trash.": "Eltűnik erről a listáról. A Kukából visszaállíthatod.",
    View: "Megtekintés",
    "Load more": "Továbbiak betöltése",
    "Loading…": "Betöltés…",
    "No submissions yet.": "Még nincs beküldés.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "hu": FIELD_SETTINGS_TRANSLATIONS } })["hu"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "hu": FORMS_LEAVE_GUARD_TRANSLATIONS } })["hu"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "hu": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["hu"],
};
