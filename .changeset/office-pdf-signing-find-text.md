---
"@jini-ai/office": patch
---

Fix three PDF behaviours:

- The owner's own and unassigned "Date signed" boxes can be filled again on a draft with another signer. Only a box assigned or labelled to a different signer is refused. Without a saved signature, the draft's selected signer is the owner.
- `pdf.find_text` can reach every blank: `lineOffset` now counts across all searched pages, and `nextLineOffset` is returned whenever blanks remain.
- Repeating Finish with the same revision returns the signed draft instead of reporting that the draft changed.
