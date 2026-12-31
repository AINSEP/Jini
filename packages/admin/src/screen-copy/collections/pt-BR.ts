
export const COLLECTIONS_LIST_I18N = {
    Content: "Conteúdo",
    Collections: "Coleções",
    "Content types you define, each with its own set of entries.":
      "Tipos de conteúdo que você define, cada um com seu próprio conjunto de entradas.",
    "New content type": "Novo tipo de conteúdo",
    Key: "Chave",
    Fields: "Campos",
    "Queryable fields": "Campos pesquisáveis",
    Entries: "Entradas",
    "Manage entries": "Gerenciar entradas",
    "No Collections yet.": "Ainda não há coleções.",
    "Create your first content type to start adding entries.":
      "Crie seu primeiro tipo de conteúdo para começar a adicionar entradas.",
    Deprecate: "Marcar como obsoleto",
    Delete: "Excluir definitivamente",
    Reactivate: "Reativar",
    "Deprecate content type": "Marcar tipo de conteúdo como obsoleto",
    "Delete content type": "Excluir tipo de conteúdo permanentemente",
    "Actions for content type \"{label}\"": "Ações para o tipo de conteúdo \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "Campo",
    Required: "Obrigatório",
    "Use for filtering and sorting": "Usar para filtrar e ordenar",
    "Remove field": "Remover campo",
    "Add field": "Adicionar campo",
    "Create content type": "Criar tipo de conteúdo",
    "Edit fields —": "Editar campos —",
    "Save fields": "Salvar campos",
    "Edit fields": "Editar campos",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "Todas as entradas de \"{label}\" nesta coleção.",
    "New entry": "Nova entrada",
    "No entries yet in {label}.": "Ainda não há entradas em {label}.",
    "Edit {label} entry": "Editar entrada de {label}",
    "New {label} entry": "Nova entrada de {label}",
    "Update this entry's title, fields, and body.": "Atualize o título, os campos e o corpo desta entrada.",
    "Entry title": "Título da entrada",
    Publish: "Publicar",
    Unpublish: "Cancelar publicação",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "falha ao carregar entradas",
    "failed to load content types": "falha ao carregar tipos de conteúdo",
    "failed to load entry": "falha ao carregar entrada",
    "save failed": "falha ao salvar",
    "Fix the invalid JSON before saving.": "Corrija o JSON inválido antes de salvar.",
    "Failed to create content type": "Falha ao criar tipo de conteúdo",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "A chave deve começar com uma letra minúscula e conter apenas letras minúsculas, dígitos e sublinhados (máx. 64 caracteres).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "O nome do campo deve começar com uma letra minúscula e conter apenas letras minúsculas, dígitos e sublinhados.",
    "Label is required.": "O rótulo é obrigatório.",
    "At least one field is required.": "É necessário pelo menos um campo.",
    "Failed to update fields": "Falha ao atualizar campos",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Incorporar", "Copy embed code": "Copiar código de incorporação", Copied: "Copiado" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Carregando entradas…", 'Unknown content type "{contentTypeKey}".': 'Tipo de conteúdo desconhecido "{contentTypeKey}".', "Entry slug": "Slug da entrada", "Loading entry…": "Carregando entrada…", "Entry not found.": "Entrada não encontrada.", Formatting: "Formatação", "Choose only the fields you need to filter or sort by.": "Escolha apenas os campos necessários para filtrar ou ordenar.", "e.g. {example}": "ex.: {example}", "e.g. Recipe": "ex.: Receita", "Remove this field from the new content type": "Remover este campo do novo tipo de conteúdo", "Remove this field from this content type": "Remover este campo deste tipo de conteúdo", "Loading content types…": "Carregando tipos de conteúdo…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
