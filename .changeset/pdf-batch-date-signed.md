---
'@jini-ai/office': patch
---

Batch fill and sign dates only the owner's own Date signed boxes. Another signer's date box is left empty, and giving it a date is refused.
A date placed on a blank without a label is judged by the text printed beside it, so a date of birth blank stays empty.
A label in a separate text run to the left of a blank counts too, a placed blank with no printed label is left empty, and "Today's date" reads as a signing date. The result lists the date fields left empty in `emptyDateFields`.
