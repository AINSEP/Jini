
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Nenhuma taxonomia ainda",
    "Copy HTML embed": "Copiar incorporação HTML",
    "Copied!": "Copiado!",
    "Could not copy embed": "Não foi possível copiar a incorporação",
    Content: "Conteúdo",
    "Categories & Tags": "Categorias e Tags",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "Organize o conteúdo com taxonomias e termos — categorias, tags e qualquer hierarquia personalizada que você definir.",
    "New taxonomy": "Nova taxonomia",
    "+ Add term": "+ Adicionar termo",
    "New term in {name}": "Novo termo em {name}",
    "Term name": "Nome do termo",
    "(top level)": "(nível superior)",
    "Add term": "Adicionar termo",
    Hierarchical: "Hierárquica",
    "Create taxonomy": "Criar taxonomia",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "Mesclar com outro termo",
    "Choose a term…": "Escolha um termo…",
    "Planning…": "Planejando…",
    "Plan merge": "Planejar mesclagem",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Isso moverá {count} atribuição(ões) de conteúdo sobrepostas para o termo de destino e mesclará",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "com ele. Confirmar emite um token de execução único — nada foi mesclado ainda.",
    "Confirming…": "Confirmando…",
    "Confirm merge": "Confirmar mesclagem",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Confirmado. Executar mescla os termos agora — esta ação não pode ser desfeita.",
    "Merging…": "Mesclando…",
    "Execute merge": "Executar mesclagem",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "Superior",
    Version: "Versão",
    Rename: "Renomear",
    "Delete term": "Excluir termo",
    "Delete taxonomy": "Excluir taxonomia",
    "Move to trash?": "Mover para a lixeira?",
    "Move to trash": "Mover para a lixeira",
    'Move "{name}" to trash?': "Mover \"{name}\" para a lixeira?",
    'Move "{name}" and its terms to trash?': "Mover \"{name}\" e seus termos para a lixeira?",
    "No terms yet.": "Ainda não há termos.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "O nome é obrigatório.",
    "Failed to create taxonomy": "Falha ao criar a taxonomia",
    "Failed to create term": "Falha ao criar o termo",
    "Renamed.": "Renomeado.",
    "Failed to rename term": "Falha ao renomear o termo",
    "failed to load taxonomies": "falha ao carregar as taxonomias",
    "Failed to delete term": "Falha ao excluir o termo",
    "Failed to delete taxonomy": "Falha ao excluir a taxonomia",
    "Failed to plan the merge": "Falha ao planejar a mesclagem",
    "Failed to confirm the merge": "Falha ao confirmar a mesclagem",
    "Failed to execute the merge": "Falha ao executar a mesclagem",
    "Actions for taxonomy \"{name}\"": "Ações para a taxonomia \"{name}\"",
    "Actions for term \"{name}\"": "Ações para o termo \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Ver mais", "Show less": "Ver menos", "Search terms": "Buscar termos" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Digite um nome e pressione Enter" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Marque as categorias e tags que se aplicam e salve.", "Save categories & tags": "Salvar categorias e tags", "Categories & tags saved.": "Categorias e tags salvas.", "Failed to save categories & tags": "Não foi possível salvar as categorias e tags", "Loading categories & tags…": "Carregando categorias e tags…", "Failed to load categories & tags": "Não foi possível carregar as categorias e tags" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
