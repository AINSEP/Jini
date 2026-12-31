import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Attribut", "e.g. Enter your work email": "p. ex. Saisissez votre e-mail professionnel", "Existing fields cannot be removed once created": "Les champs existants ne peuvent pas être supprimés après leur création", "Loading submission…": "Chargement de l’envoi…", "Loading submissions…": "Chargement des envois…", "Form sections": "Sections du formulaire", "Loading form…": "Chargement du formulaire…", "Loading forms…": "Chargement des formulaires…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Champ inconnu",

    "Created / Updated": "Créé / Mis à jour",
    "Created {created} · Updated {updated}": "Créé {created} · Mis à jour {updated}",
    "Created {date}": "Créé {date}",
    "Updated {date}": "Mis à jour {date}",
    "Builder": "Constructeur",
    "HTML": "HTML",
    "Form authoring mode": "Mode de rédaction du formulaire",
    "Form HTML": "HTML du formulaire",
    "Copy HTML embed": "Copier le code HTML intégré",
    "Copied!": "Copié !",
    "Could not copy embed": "Impossible de copier le code intégré",
    "Send": "Envoyer",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "Ce formulaire a changé depuis que vous l'avez ouvert. Rechargez-le pour voir la dernière version.",
    "Reload form": "Recharger le formulaire",
    "Reloading discards your unsaved changes.": "Le rechargement supprime vos modifications non enregistrées.",
    "Create form": "Créer le formulaire",
    Form: "Formulaire",
    "Configure a new form's fields.": "Configurez les champs d'un nouveau formulaire.",
    "Configure this form's fields, or review its submissions.": "Configurez les champs de ce formulaire, ou consultez ses soumissions.",
    Submissions: "Soumissions",
    "Back to forms": "Retour aux formulaires",
    "Actions for form \"{name}\"": "Actions pour le formulaire \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "Déplacer vers la corbeille ?",
    "Move to trash": "Déplacer vers la corbeille",
    Move: "Déplacer",
    "to trash? It will disappear from the site and from this list.": "vers la corbeille ? Elle disparaîtra du site et de cette liste.",
    "Field attributes —": "Attributs du champ —",
    "CSS classes": "Classes CSS",
    "HTML attributes": "Attributs HTML",
    Value: "Valeur",
    Remove: "Supprimer",
    "Add attribute": "Ajouter un attribut",
    ID: "ID",
    Type: "Type",
    Req: "Oblig.",
    "Max length": "Longueur max.",
    "Add field": "Ajouter un champ",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Texte court", "Paragraphe", "E-mail", "Téléphone", "Adresse web", "Nombre", "Curseur", "Date", "Heure", "Date et heure",
    "Liste déroulante", "Liste à choix multiples", "Boutons radio", "Case à cocher", "Cases à cocher", "Interrupteur", "Envoi de fichier", "Valeur masquée",
    "Texte", "Choix", "Nombres et dates", "Autre",
    "Réglages du champ —", "Réglages du champ « {name} »", "Classes CSS et attributs HTML", "Obligatoire", "Réglages", "Texte indicatif",
    "Texte d’aide", "Affiché sous le champ et lu par les lecteurs d’écran.", "Options",
    "Le libellé est ce que voient les visiteurs. La valeur est ce que l’envoi enregistre ; elle suit le libellé tant que vous ne la modifiez pas.",
    "Libellé de l’option {n}", "Valeur de l’option {n}", "Option {n} sélectionnée par défaut", "Monter l’option {n}", "Descendre l’option {n}", "Supprimer l’option {n}", "Ajouter une option",
    "Par défaut", "Cochée par défaut", "Aucune", "Longueur", "Longueur minimale", "Min.", "Max.", "Motif",
    "Facultatif. Toute la réponse doit correspondre, p. ex. [0-9]+ pour des chiffres uniquement. Les groupes, | et plus d’une répétition ne sont pas pris en charge.",
    "Plage", "Pas", "Fichiers", "Ne cochez rien pour accepter tous les types sûrs : images, vidéo et PDF.", "Images", "Vidéos", "PDF", "Taille max. (Mo)",
    "La longueur doit être un nombre entier.", "Le minimum ne doit pas dépasser le maximum.", "Ce motif n’est pas pris en charge.", "Saisissez des nombres pour min., max. et pas.",
    "Le pas doit être supérieur à 0.", "Ajoutez au moins une option.", "Chaque option doit avoir un libellé et une valeur unique.", "La valeur par défaut doit être un nombre.", "La taille max. est de 10 Mo.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["Abandonner les modifications non enregistrées ?", "Les modifications de ce formulaire n’ont pas été enregistrées.", "Abandonner les modifications", "Continuer l’édition",
    "Les classes sont libres, p. ex. Tailwind md:col-span-2. Les noms d’attribut doivent être aria-*, data-* ou un attribut de mise en page sûr ; les gestionnaires d’événements comme onclick sont refusés."];

export const FORMS_LIST_I18N = {
    Back: "Retour",
    Content: "Contenu",
    Forms: "Formulaires",
    "Manage the forms embedded across the site and their submissions.":
      "Gérez les formulaires intégrés sur le site et leurs soumissions.",
    "New form": "Nouveau formulaire",
    "No forms yet.": "Aucun formulaire pour le moment.",
    "Create your first form to start collecting submissions.":
      "Créez votre premier formulaire pour commencer à recevoir des soumissions.",
    Slug: "Slug",
    Fields: "Champs",
    Notify: "Notifier",
    off: "désactivé",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Destination des réponses",
    "Chargement des fournisseurs de formulaires…",
    "Les réponses sont enregistrées dans la boîte de réception de ce site.",
    "Les réponses sont vérifiées selon les champs de votre formulaire.",
    "La protection anti-spam est activée.",
    "Les robots et les envois répétés sont bloqués. Par défaut, un visiteur peut envoyer un formulaire jusqu’à 5 fois par minute, et au plus tôt 1 seconde après l’avoir ouvert.",
    "Les pages exportées peuvent être moins protégées. Si vous écrivez votre propre code d’intégration, conservez les champs masqués du HTML copié.",
    "Si vous modifiez ce choix, vos champs et les réponses passées sont conservés. Republiez ensuite chaque page qui affiche ce formulaire.",
    "Ce formulaire ne peut pas recueillir de réponses, car son fournisseur de formulaires est désactivé ou en échec. Activez son extension dans Extensions ou choisissez un autre fournisseur. Votre choix enregistré est conservé et les autres modifications sont toujours enregistrées.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "Retour aux soumissions",
    "Submitted at": "Soumis le",
    "Schema hash": "Empreinte du schéma",
    "Technical details": "Détails techniques",
    "Source IP": "IP source",
    "Delete submission": "Supprimer la soumission",
    "Confirm delete": "Confirmer la suppression",
    "Delete permanently?": "Supprimer définitivement ?",
    "This cannot be undone.": "Cette action est irréversible.",
    "It will disappear from this list. You can restore it from the Trash.": "Elle disparaîtra de cette liste. Vous pouvez la restaurer depuis la corbeille.",
    View: "Afficher",
    "Load more": "Charger plus",
    "Loading…": "Chargement…",
    "No submissions yet.": "Aucune soumission pour le moment.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "fr": FIELD_SETTINGS_TRANSLATIONS } })["fr"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "fr": FORMS_LEAVE_GUARD_TRANSLATIONS } })["fr"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "fr": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["fr"],
};
