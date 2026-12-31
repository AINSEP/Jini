
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Aucune taxonomie pour le moment",
    "Copy HTML embed": "Copier le code HTML intégré",
    "Copied!": "Copié !",
    "Could not copy embed": "Impossible de copier le code intégré",
    Content: "Contenu",
    "Categories & Tags": "Catégories et étiquettes",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "Organisez le contenu avec des taxonomies et des termes — catégories, étiquettes et toute hiérarchie personnalisée que vous définissez.",
    "New taxonomy": "Nouvelle taxonomie",
    "+ Add term": "+ Ajouter un terme",
    "New term in {name}": "Nouveau terme dans {name}",
    "Term name": "Nom du terme",
    "(top level)": "(niveau supérieur)",
    "Add term": "Ajouter un terme",
    Hierarchical: "Hiérarchique",
    "Create taxonomy": "Créer la taxonomie",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "Fusionner avec un autre terme",
    "Choose a term…": "Choisissez un terme…",
    "Planning…": "Planification…",
    "Plan merge": "Planifier la fusion",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Cela déplacera {count} attribution(s) de contenu se chevauchant vers le terme cible et fusionnera",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "avec lui. La confirmation émet un jeton d'exécution à usage unique — rien n'est encore fusionné.",
    "Confirming…": "Confirmation…",
    "Confirm merge": "Confirmer la fusion",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Confirmé. L'exécution fusionne les termes immédiatement — cette action est irréversible.",
    "Merging…": "Fusion…",
    "Execute merge": "Exécuter la fusion",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "Parent",
    Version: "Version",
    Rename: "Renommer",
    "Delete term": "Supprimer le terme",
    "Delete taxonomy": "Supprimer la taxonomie",
    "Move to trash?": "Déplacer vers la corbeille ?",
    "Move to trash": "Déplacer vers la corbeille",
    'Move "{name}" to trash?': "Déplacer « {name} » vers la corbeille ?",
    'Move "{name}" and its terms to trash?': "Déplacer « {name} » et ses termes vers la corbeille ?",
    "No terms yet.": "Aucun terme pour le moment.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "Le nom est obligatoire.",
    "Failed to create taxonomy": "Échec de la création de la taxonomie",
    "Failed to create term": "Échec de la création du terme",
    "Renamed.": "Renommé.",
    "Failed to rename term": "Échec du renommage du terme",
    "failed to load taxonomies": "échec du chargement des taxonomies",
    "Failed to delete term": "Échec de la suppression du terme",
    "Failed to delete taxonomy": "Échec de la suppression de la taxonomie",
    "Failed to plan the merge": "Échec de la planification de la fusion",
    "Failed to confirm the merge": "Échec de la confirmation de la fusion",
    "Failed to execute the merge": "Échec de l'exécution de la fusion",
    "Actions for taxonomy \"{name}\"": "Actions pour la taxonomie \"{name}\"",
    "Actions for term \"{name}\"": "Actions pour le terme \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Voir plus", "Show less": "Voir moins", "Search terms": "Rechercher des termes" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Saisissez un nom, puis appuyez sur Entrée" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Cochez les catégories et étiquettes qui s’appliquent, puis enregistrez.", "Save categories & tags": "Enregistrer les catégories et étiquettes", "Categories & tags saved.": "Catégories et étiquettes enregistrées.", "Failed to save categories & tags": "Impossible d’enregistrer les catégories et étiquettes", "Loading categories & tags…": "Chargement des catégories et étiquettes…", "Failed to load categories & tags": "Impossible de charger les catégories et étiquettes" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
