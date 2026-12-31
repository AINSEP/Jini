
export const MEDIA_ADDONS_I18N = {
    Close: "닫기", "Previous asset": "이전 자산", "Next asset": "다음 자산", Media: "미디어", "Loading media…": "미디어를 불러오는 중…", "Remote image URL": "원격 이미지 URL", "Import from URL": "URL에서 가져오기", "Importing…": "가져오는 중…", "Imported image alt text (optional)": "가져온 이미지의 대체 텍스트(선택 사항)", "Could not import media.": "미디어를 가져올 수 없습니다.",
    "Created by": "생성자", Unknown: "알 수 없음", Provider: "제공업체", Model: "모델", "Upload image": "이미지 업로드", Import: "가져오기", "Enter an https:// image URL.": "https:// 이미지 URL을 입력하세요.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "지금 휴지통으로 옮기는 항목은 {days}일 후 영구 삭제됩니다. 이전에 옮긴 항목은 해당 행에 표시된 날짜가 유지됩니다.", "Kept until deleted": "삭제할 때까지 보관", "{days} days left": "{days}일 남음", "Trash is empty.": "휴지통이 비어 있습니다.", "Media you trash appears here.": "휴지통으로 옮긴 미디어가 여기에 표시됩니다.", Restore: "복원", "failed to restore": "복원하지 못했습니다", "Long image": "긴 이미지",
    "That media item wasn't found.": "해당 미디어 항목을 찾을 수 없습니다.", "Extra large": "매우 크게", "Size": "크기", "Small": "작게", "Medium": "보통", "Large": "크게", "Upload video": "동영상 업로드", "Upload image or video": "이미지 또는 동영상 업로드",
    "Video captions": "동영상 자막", "WebVTT file": "WebVTT 파일", "No captions": "자막 없음", "Could not load caption files.": "자막 파일을 불러올 수 없습니다.", "Caption language": "자막 언어", "Caption label": "자막 라벨", "This file is too large to upload here. The limit is {limit} MiB.": "파일이 너무 커서 여기에 업로드할 수 없습니다. 최대 {limit} MiB입니다.", "more media could not be loaded": "미디어를 더 불러올 수 없습니다",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "영구 삭제할까요?",
    "Delete permanently": "영구 삭제",
    "Permanently delete": "영구 삭제",
    "This cannot be undone.": "이 작업은 되돌릴 수 없습니다.",
    "Close editing": "편집 닫기",
    "Edit metadata": "메타데이터 편집",
    Trash: "휴지통",
    Edit: "편집",
    Replace: "바꾸기",
    Remove: "제거",
    "Media unavailable": "미디어를 사용할 수 없음",
    "Broken media reference": "손상된 미디어 참조",
    "Edit this instance": "이 인스턴스 편집",
    "Actions for \"{title}\"": "\"{title}\" 작업",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "편집 중",
    Title: "제목",
    Alt: "대체 텍스트",
    Slug: "슬러그",
    Caption: "캡션",
    Credit: "크레딧",
    "Width (px)": "너비(px)",
    "Height (px)": "높이(px)",
    "CSS class (optional)": "CSS 클래스(선택 사항)",
    "File URL": "파일 URL",
    "Embed code": "임베드 코드",
    sha256: "sha256",
    Copied: "복사됨",
    Copy: "복사",
    "Saving…": "저장 중…",
    Save: "저장",
    Cancel: "취소",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "{title} 선택",
    "{count} selected": "{count}개 선택됨",
    "Move to Trash": "휴지통으로 이동",
    "failed to load media": "미디어를 불러오지 못했습니다",
    "upload failed": "업로드에 실패했습니다",
    "delete failed": "삭제에 실패했습니다",
    "failed to save media metadata": "미디어 메타데이터를 저장하지 못했습니다",
    "Drop the file to upload": "파일을 놓아 업로드",
    "This file type can't be uploaded here.": "이 형식의 파일은 여기에 업로드할 수 없습니다.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "HTML 속성(선택 사항)",
    "Event handler attributes like '{attribute}' are not allowed.": "'{attribute}'와(과) 같은 이벤트 핸들러 속성은 허용되지 않습니다.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}'에는 javascript: 값을 사용할 수 없습니다.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}'에는 안전하지 않은 스타일 값을 사용할 수 없습니다.",
    "Could not parse HTML attributes near '{fragment}'.": "'{fragment}' 근처의 HTML 속성을 구문 분석할 수 없습니다.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}'은(는) 허용된 HTML 속성이 아닙니다.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "콘텐츠",
    "Upload and manage image and video assets used across the site.":
      "사이트 전체에서 사용되는 이미지 및 동영상 자산을 업로드하고 관리하세요.",
    All: "전체",
    Images: "이미지",
    Videos: "동영상",
    "External Providers": "외부 공급자",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "아직 이미지가 없습니다.",
    "No videos yet.": "아직 동영상이 없습니다.",
    "Uploaded images appear here once you add them.": "업로드한 이미지가 여기에 표시됩니다.",
    "Uploaded videos appear here once you add them.": "업로드한 동영상이 여기에 표시됩니다.",
    "Some items have no detected type and aren't shown in this tab.": "일부 항목은 유형을 확인할 수 없어 이 탭에 표시되지 않습니다.",
    "You can find them on the All tab.": "전체 탭에서 찾을 수 있습니다.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "정렬 기준",
    "Created (newest first)": "생성일 (최신순)",
    "Alphabetical (A–Z)": "알파벳순 (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "“{title}” 편집",
    "View \"{title}\" larger": "“{title}” 크게 보기",
    "native": "원본 크기",
    "failed to read file": "파일을 읽을 수 없습니다",
    "File to upload": "업로드할 파일",
    "Choose file": "파일 선택",
    "No file chosen": "선택된 파일 없음",
    "Alt text (optional)": "대체 텍스트(선택 사항)",
    "Uploading…": "업로드 중…",
    Upload: "업로드",
    "No media uploaded yet.": "아직 업로드된 미디어가 없습니다.",
    "Use Upload image above to add your first file.": "위의 이미지 업로드를 사용해 첫 파일을 추가하세요.",
    "Preview not available": "미리보기를 사용할 수 없습니다",
    "Untitled asset": "제목 없는 자산",
    "Download original": "원본 다운로드",
  };

export const copy = {
  ...MEDIA_LIBRARY_I18N,
  ...MEDIA_TOOLBAR_BASE_I18N,
  ...MEDIA_EDIT_PANEL_I18N,
  ...MEDIA_HTML_ATTRIBUTES_I18N,
  ...MEDIA_DIALOGS_BASE_I18N,
  ...MEDIA_HOOKS_I18N,
  ...MEDIA_ADDONS_I18N,
};
