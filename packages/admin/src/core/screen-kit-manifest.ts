export const screenKitRequirements = {
  "Dashboard": {
    "components": ["Icon"],
    "query": ["useFetchQuery", "useInvalidate"]
  },
  "Database": {
    "components": ["Icon", "TabBar"],
    "query": ["useFetchMutation", "useFetchQuery", "useInvalidate"]
  },
  "Import/Export": {
    "components": ["Icon", "TabBar"],
    "query": ["useFetchQuery"]
  },
  "Library": {
    "components": ["FileDropzone", "Icon", "TabBar", "Toast"],
    "hooks": ["useSettlementGeneration"],
    "query": ["useFetchMutation", "useFetchQuery", "useInvalidate"]
  },
  "Sites": {
    "components": ["Icon"],
    "hooks": ["useConfirmController", "useFocusTrap", "useNativeDialog"],
    "query": ["useFetchQuery", "useInvalidate"]
  },
  "Skills": {
    "components": ["ErrorNotice", "Icon", "SettingsDialogShell"],
    "hooks": ["useFocusTrap"]
  },
  "Trash": {
    "components": ["InfoTip"],
    "hooks": ["useConfirmController", "useFocusTrap", "useNativeDialog", "useSettlementGeneration"],
    "query": ["useFetchQuery", "useInvalidate"]
  },
  "Workspace": {
    "query": ["useCachedLoader", "useFetchMutation", "useFetchQuery"]
  }
} as const;
