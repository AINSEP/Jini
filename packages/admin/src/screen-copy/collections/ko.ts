
export const COLLECTIONS_LIST_I18N = {
    Content: "콘텐츠",
    Collections: "컬렉션",
    "Content types you define, each with its own set of entries.":
      "직접 정의하는 콘텐츠 유형이며, 각 유형은 고유한 항목 집합을 가집니다.",
    "New content type": "새 콘텐츠 유형",
    Key: "키",
    Fields: "필드",
    "Queryable fields": "조회 가능한 필드",
    Entries: "항목",
    "Manage entries": "항목 관리",
    "No Collections yet.": "아직 컬렉션이 없습니다.",
    "Create your first content type to start adding entries.": "첫 번째 콘텐츠 유형을 만들어 항목 추가를 시작하세요.",
    Deprecate: "지원 중단으로 표시",
    Delete: "영구 삭제",
    Reactivate: "재활성화",
    "Deprecate content type": "콘텐츠 유형을 지원 중단으로 표시",
    "Delete content type": "콘텐츠 유형을 영구 삭제",
    "Actions for content type \"{label}\"": "콘텐츠 유형 \"{label}\" 작업",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "필드",
    Required: "필수",
    "Use for filtering and sorting": "필터링 및 정렬에 사용",
    "Remove field": "필드 제거",
    "Add field": "필드 추가",
    "Create content type": "콘텐츠 유형 만들기",
    "Edit fields —": "필드 편집 —",
    "Save fields": "필드 저장",
    "Edit fields": "필드 편집",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "이 컬렉션의 모든 \"{label}\" 항목입니다.",
    "New entry": "새 항목",
    "No entries yet in {label}.": "{label}에 아직 항목이 없습니다.",
    "Edit {label} entry": "{label} 항목 편집",
    "New {label} entry": "새 {label} 항목",
    "Update this entry's title, fields, and body.": "이 항목의 제목, 필드, 본문을 업데이트합니다.",
    "Entry title": "항목 제목",
    Publish: "게시",
    Unpublish: "게시 취소",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "항목을 불러오지 못했습니다",
    "failed to load content types": "콘텐츠 유형을 불러오지 못했습니다",
    "failed to load entry": "항목을 불러오지 못했습니다",
    "save failed": "저장하지 못했습니다",
    "Fix the invalid JSON before saving.": "저장하기 전에 잘못된 JSON을 수정하세요.",
    "Failed to create content type": "콘텐츠 유형을 만들지 못했습니다",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "키는 소문자로 시작해야 하며 소문자, 숫자, 밑줄만 포함할 수 있습니다(최대 64자).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "필드 이름은 소문자로 시작해야 하며 소문자, 숫자, 밑줄만 포함할 수 있습니다.",
    "Label is required.": "레이블은 필수입니다.",
    "At least one field is required.": "필드는 하나 이상 필요합니다.",
    "Failed to update fields": "필드 업데이트에 실패했습니다",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "임베드", "Copy embed code": "임베드 코드 복사", Copied: "복사됨" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "항목을 불러오는 중…", 'Unknown content type "{contentTypeKey}".': '알 수 없는 콘텐츠 유형 "{contentTypeKey}"입니다.', "Entry slug": "항목 슬러그", "Loading entry…": "항목을 불러오는 중…", "Entry not found.": "항목을 찾을 수 없습니다.", Formatting: "서식", "Choose only the fields you need to filter or sort by.": "필터링하거나 정렬하는 데 필요한 필드만 선택하세요.", "e.g. {example}": "예: {example}", "e.g. Recipe": "예: 레시피", "Remove this field from the new content type": "새 콘텐츠 유형에서 이 필드 제거", "Remove this field from this content type": "이 콘텐츠 유형에서 이 필드 제거", "Loading content types…": "콘텐츠 유형을 불러오는 중…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
