import { useId, useState } from 'react';

/** Track the folder list's disclosure state and accessible ID. */
export function useFolderChips() {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return { expanded, setExpanded, id };
}
