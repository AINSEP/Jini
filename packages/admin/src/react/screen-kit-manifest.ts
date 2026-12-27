export const screenKitRequirements = {
  "Trash": {
    "components": ["InfoTip"],
    "hooks": ["useConfirmController", "useFocusTrap", "useNativeDialog", "useSettlementGeneration"],
    "query": ["useFetchQuery", "useInvalidate"]
  }
} as const;
