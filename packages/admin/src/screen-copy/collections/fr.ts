
export const COLLECTIONS_LIST_I18N = {
    Content: "Contenu",
    Collections: "Collections",
    "Content types you define, each with its own set of entries.":
      "Types de contenu que vous définissez, chacun avec son propre ensemble d'entrées.",
    "New content type": "Nouveau type de contenu",
    Key: "Clé",
    Fields: "Champs",
    "Queryable fields": "Champs interrogeables",
    Entries: "Entrées",
    "Manage entries": "Gérer les entrées",
    "No Collections yet.": "Aucune collection pour le moment.",
    "Create your first content type to start adding entries.":
      "Créez votre premier type de contenu pour commencer à ajouter des entrées.",
    Deprecate: "Marquer comme obsolète",
    Delete: "Supprimer définitivement",
    Reactivate: "Réactiver",
    "Deprecate content type": "Rendre le type de contenu obsolète",
    "Delete content type": "Supprimer définitivement le type de contenu",
    "Actions for content type \"{label}\"": "Actions pour le type de contenu \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "Champ",
    Required: "Obligatoire",
    "Use for filtering and sorting": "Utiliser pour filtrer et trier",
    "Remove field": "Supprimer le champ",
    "Add field": "Ajouter un champ",
    "Create content type": "Créer le type de contenu",
    "Edit fields —": "Modifier les champs —",
    "Save fields": "Enregistrer les champs",
    "Edit fields": "Modifier les champs",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "Toutes les entrées « {label} » de cette collection.",
    "New entry": "Nouvelle entrée",
    "No entries yet in {label}.": "Aucune entrée pour le moment dans {label}.",
    "Edit {label} entry": "Modifier l'entrée {label}",
    "New {label} entry": "Nouvelle entrée {label}",
    "Update this entry's title, fields, and body.": "Mettez à jour le titre, les champs et le corps de cette entrée.",
    "Entry title": "Titre de l'entrée",
    Publish: "Publier",
    Unpublish: "Dépublier",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "échec du chargement des entrées",
    "failed to load content types": "échec du chargement des types de contenu",
    "failed to load entry": "échec du chargement de l'entrée",
    "save failed": "échec de l'enregistrement",
    "Fix the invalid JSON before saving.": "Corrigez le JSON invalide avant d'enregistrer.",
    "Failed to create content type": "Échec de la création du type de contenu",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "La clé doit commencer par une lettre minuscule et ne contenir que des lettres minuscules, des chiffres et des traits de soulignement (64 caractères max.).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "Le nom du champ doit commencer par une lettre minuscule et ne contenir que des lettres minuscules, des chiffres et des traits de soulignement.",
    "Label is required.": "Le libellé est obligatoire.",
    "At least one field is required.": "Au moins un champ est obligatoire.",
    "Failed to update fields": "Échec de la mise à jour des champs",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Intégration", "Copy embed code": "Copier le code d'intégration", Copied: "Copié" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Chargement des entrées…", 'Unknown content type "{contentTypeKey}".': 'Type de contenu inconnu « {contentTypeKey} ».', "Entry slug": "Slug de l’entrée", "Loading entry…": "Chargement de l’entrée…", "Entry not found.": "Entrée introuvable.", Formatting: "Mise en forme", "Choose only the fields you need to filter or sort by.": "Choisissez uniquement les champs nécessaires pour filtrer ou trier.", "e.g. {example}": "p. ex. {example}", "e.g. Recipe": "p. ex. Recette", "Remove this field from the new content type": "Retirer ce champ du nouveau type de contenu", "Remove this field from this content type": "Retirer ce champ de ce type de contenu", "Loading content types…": "Chargement des types de contenu…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
