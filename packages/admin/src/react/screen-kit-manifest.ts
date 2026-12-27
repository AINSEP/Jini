export const screenKitRequirements = {
  "Dashboard": {
    "components": ["Icon"],
    "query": ["useFetchQuery", "useInvalidate"]
  },
  "Sites": {
    "components": ["Icon"],
    "hooks": ["useConfirmController", "useFocusTrap", "useNativeDialog"],
    "query": ["useFetchQuery", "useInvalidate"]
  },
  "Trash": {
    "components": ["InfoTip"],
    "hooks": ["useConfirmController", "useFocusTrap", "useNativeDialog", "useSettlementGeneration"],
    "query": ["useFetchQuery", "useInvalidate"]
  }
} as const;
