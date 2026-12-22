---
"@jini-ai/office": minor
---

PowerPoint export of HTML slide decks now has editable text. The slide picture is taken with that text hidden and native text boxes are placed over it; charts, drawings and special text effects stay in the picture. `deck.export` reports `editableSlides` and `pictureSlides`. Hosts with their own `SlideCapture` can add the optional `separateText` method; without it the export is unchanged. `@jini-ai/office/slides/pptx` now also needs the optional peer `jszip`.
