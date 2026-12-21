import type { ToolRegistration } from '@jini-ai/core';

export const boardToolDescriptions = {
  'design.checkpoint.list': {
    purpose: 'List durable design turn checkpoints and their before and after revision numbers.',
    description: [
      'List durable design turn checkpoints and their before and after revision numbers.',
      'Use when: You want to locate a previous design turn on a board.',
      'Don\'t use when: You have a checkpoint ID and want its changes. Use design.checkpoint.diff.',
      'Arguments: boardId.',
      'Returns: An array of id, status, beforeRevision and afterRevision.',
      'Side effects: Reads checkpoint history.',
      'Fails when: canvas.board.missing for an unknown board.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'design history previous edits checkpoints',
      queries: [
        'Show me the changes saved for this design.',
        'What earlier versions are available?',
      ],
    } },
  },
  'design.checkpoint.diff': {
    purpose: 'Summarize added, removed and updated stable IDs in one design checkpoint.',
    description: [
      'Summarize added, removed and updated stable IDs in one design checkpoint.',
      'Use when: You need to see which design records a previous turn changed.',
      'Don\'t use when: You want to restore the design. Use design.checkpoint.restore.',
      'Arguments: boardId and checkpointId from design.checkpoint.list.',
      'Returns: An array of kind, id and change (added, updated or removed).',
      'Side effects: Reads checkpoint history.',
      'Fails when: canvas.board.missing for an unknown board or ToolInputError if the checkpoint is absent.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'compare versions changes design diff',
      queries: [
        'What changed in that design turn?',
        'Show me what the last update added.',
      ],
    } },
  },
  'design.checkpoint.restore': {
    purpose: 'Restore the before state as a new revision. Requires human approval of this board, checkpoint and revision.',
    description: [
      'Restore the before state as a new revision. Requires human approval of this board, checkpoint and revision.',
      'Use when: You have reviewed the checkpoint and the user approves restoring its before state.',
      'Don\'t use when: You are inspecting what changed. Use design.checkpoint.diff.',
      'Arguments: boardId, checkpointId and expectedRevision.',
      'Returns: revision of the restored board.',
      'Side effects: Commits the checkpoint’s before state as a new revision after approval.',
      'Fails when: canvas.revision.stale or canvas.commit.conflict if the board or turn changes. ToolInputError if approval expired or does not match the caller, or the checkpoint is missing.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'restore design undo edits earlier version',
      queries: [
        'Put the board back the way it was before that edit.',
        'Restore the design from before that turn.',
      ],
    } },
  },
  'design.flow.link': {
    purpose: 'Create or replace a prototype hotspot that navigates, opens an overlay, or goes back.',
    description: [
      'Create or replace a stable hotspot on a handled element, with navigate, overlay or back behavior. Supports click, hover, or a screen-wide delay, plus optional transition data.',
      'Use when: You want a prototype interaction to navigate, go back or display an overlay.',
      'Don\'t use when: You want to remove a hotspot. Use design.flow.unlink.',
      'Arguments: boardId, expectedRevision, screenId, handle, hotspotId and action. Include targetId except for back. Optional trigger and transition. Only after-delay requires delayMs.',
      'Returns: revision after the edit.',
      'Side effects: Creates or replaces a prototype hotspot.',
      'Fails when: canvas.flow.target for missing or unexpected targetId, canvas.flow.trigger for a conflicting trigger, canvas.flow.transition for invalid transition direction, or canvas.revision.stale if the revision changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'prototype link hotspot click action',
      queries: [
        'Make this button open the next screen.',
        'Show the overlay when I click this icon.',
      ],
    } },
  },
  'design.flow.unlink': {
    purpose: 'Remove a prototype hotspot by its stable ID.',
    description: [
      'Remove a prototype hotspot by its stable ID.',
      'Use when: You need to remove a known prototype interaction.',
      'Don\'t use when: You want to create or replace a hotspot. Use design.flow.link.',
      'Arguments: boardId, expectedRevision and hotspotId.',
      'Returns: revision after the edit.',
      'Side effects: Removes any hotspot matching hotspotId.',
      'Fails when: canvas.revision.stale or canvas.commit.conflict if the board or turn changes.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'remove link delete hotspot prototype',
      queries: [
        'Remove the click action from this button.',
        'Delete that prototype connection.',
      ],
    } },
  },
  'design.flow.setStart': {
    purpose: 'Choose an existing screen as the prototype flow start.',
    description: [
      'Choose an existing screen as the prototype flow start.',
      'Use when: You want the prototype to begin on a different screen.',
      'Don\'t use when: You need to see the current start screen or links. Use design.flow.read.',
      'Arguments: boardId, expectedRevision and screenId.',
      'Returns: revision after the edit.',
      'Side effects: Updates the board’s prototype start screen.',
      'Fails when: canvas.screen.missing for an unknown screen or canvas.revision.stale if the revision changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'start screen prototype entry starting page',
      queries: [
        'Make this the first screen of the prototype.',
        'Start the preview at the home screen.',
      ],
    } },
  },
  'design.flow.read': {
    purpose: 'Read the revision, start screen and data-only prototype hotspots.',
    description: [
      'Read the revision, start screen and data-only prototype hotspots.',
      'Use when: You want to check which screen starts the prototype or where its hotspots lead.',
      'Don\'t use when: You want to change the start screen. Use design.flow.setStart.',
      'Arguments: boardId.',
      'Returns: revision, startScreenId and hotspots.',
      'Side effects: Reads the prototype flow.',
      'Fails when: canvas.board.missing for an unknown board.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'prototype flow links start screen',
      queries: [
        'Show me how the screens connect.',
        'Which screen does the prototype start on?',
      ],
    } },
  },
  'design.component.create': {
    purpose: 'Create a board-local linked text or HTML definition with typed properties, optionally attaching it to a screen element.',
    description: [
      'Create a board-local linked text or HTML definition with typed properties, optionally attaching it to a screen element.',
      'Use when: You want to define a reusable component from text or HTML.',
      'Don\'t use when: The component is already defined. Use design.component.bind to attach it.',
      'Arguments: boardId, expectedRevision, componentId and text. Optional html and properties. To attach it immediately, pass screenId and handle, with optional override or props as appropriate.',
      'Returns: revision after the edit.',
      'Side effects: Saves the component definition and optionally materializes an instance.',
      'Fails when: canvas.component.exists for a duplicate ID, canvas.component.properties-without-html for properties without HTML, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'reusable component new component design library',
      queries: [
        'Turn this label into a reusable component.',
        'Create a button component and attach it here.',
      ],
    } },
  },
  'design.component.update': {
    purpose: 'Update a board-local definition and re-materialize its instances and swap dependents, keeping their property values.',
    description: [
      'Update a board-local definition and re-materialize its instances and swap dependents, keeping their property values.',
      'Use when: You want to edit a shared component and update its linked copies.',
      'Don\'t use when: You want to change one instance. Use design.component.setProps.',
      'Arguments: boardId, expectedRevision, componentId and text. Optional html and properties.',
      'Returns: revision after the edit.',
      'Side effects: Saves the definition and rematerializes linked instances and swap dependents.',
      'Fails when: canvas.component.missing for a missing component, canvas.component.referenced-handle if an edit would remove a referenced handle, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'update component shared design linked copies',
      queries: [
        'Update the shared button design.',
        'Change the default label of this component.',
      ],
    } },
  },
  'design.component.bind': {
    purpose: 'Attach an existing board-local component to an element with optional text override and property values.',
    description: [
      'Attach an existing board-local component to an element with optional text override and property values.',
      'Use when: You want one screen element to use a shared component definition.',
      'Don\'t use when: You need to define a missing component. Use design.component.create.',
      'Arguments: boardId, expectedRevision, componentId, screenId and handle. Optional override for text components or props for declared properties.',
      'Returns: revision after the edit.',
      'Side effects: Materializes component content in the element and records a linked instance.',
      'Fails when: canvas.component.missing for an unknown component, canvas.component.exists if the element is already linked, or canvas.component.override for a text override on an HTML component.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'link component use component shared element',
      queries: [
        'Connect this element to the shared button.',
        'Make this card use the same component as the other one.',
      ],
    } },
  },
  'design.component.detach': {
    purpose: 'Unlink an existing instance while preserving its saved HTML.',
    description: [
      'Unlink an existing instance while preserving its saved HTML.',
      'Use when: You want to stop a screen element from following its shared definition.',
      'Don\'t use when: You only want to override an instance property. Use design.component.setProps.',
      'Arguments: boardId, expectedRevision, screenId and handle.',
      'Returns: revision after the edit.',
      'Side effects: Removes the instance binding and preserves the current markup.',
      'Fails when: canvas.component.unbound for an unlinked element or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'unlink component detach independent element',
      queries: [
        'Unlink this button and keep how it looks.',
        'Make this copy independent of the shared component.',
      ],
    } },
  },
  'design.component.setProps': {
    purpose: 'Set the property values of one instance, using board-local component IDs for swap slots.',
    description: [
      'Set the property values of one instance, using board-local component IDs for swap slots.',
      'Use when: You want one linked copy to have different text, visibility, or a component in a swap slot.',
      'Don\'t use when: You want to clear an override to use the default. Use design.component.resetProps.',
      'Arguments: boardId, expectedRevision, screenId, handle and props keyed by declared property names.',
      'Returns: revision after the edit.',
      'Side effects: Writes property overrides and rematerializes the instance.',
      'Fails when: canvas.component.unknown-property for an undeclared name, canvas.component.property-value for the wrong value type, or canvas.component.swap for an invalid swap target.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'component override instance settings swap',
      queries: [
        'Change only this card’s label.',
        'Swap the icon on this copy of the button.',
      ],
    } },
  },
  'design.component.resetProps': {
    purpose: 'Clear selected instance property overrides so those slots use their component defaults.',
    description: [
      'Clear selected instance property overrides so those slots use their component defaults.',
      'Use when: You want one linked copy to use the shared defaults for specific properties again.',
      'Don\'t use when: You want to set a different custom value. Use design.component.setProps.',
      'Arguments: boardId, expectedRevision, screenId, handle and names, a list of property names to reset.',
      'Returns: revision after the edit.',
      'Side effects: Removes the selected instance overrides and rematerializes the instance when needed.',
      'Fails when: canvas.component.unbound for an unlinked element, canvas.input.field for an invalid names list, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'reset component default properties clear overrides',
      queries: [
        'Restore this button’s default label.',
        'Clear the overrides on this card.',
      ],
    } },
  },
  'design.component.addVariant': {
    purpose: 'Add an exact row to a board-local HTML component’s variant matrix.',
    description: [
      'Add an exact row to a board-local HTML component’s variant matrix.',
      'Use when: You want another preset combination for an HTML component.',
      'Don\'t use when: You want to use a preset already defined. Use design.component.setVariant.',
      'Arguments: boardId, expectedRevision, componentId, key (axis names to values), and html.',
      'Returns: revision after the edit.',
      'Side effects: Adds a variant row to the component definition.',
      'Fails when: canvas.component.variant if the component lacks base HTML, the axes do not match, or the variant already exists.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'component variant new preset style option',
      queries: [
        'Add a compact version of this button.',
        'Create a dark variant of this card.',
      ],
    } },
  },
  'design.component.removeVariant': {
    purpose: 'Remove a variant row that no linked instance selects.',
    description: [
      'Remove a variant row that no linked instance selects.',
      'Use when: You want to delete an unused preset from the definition.',
      'Don\'t use when: You want to stop using it on one instance. Use design.component.setVariant.',
      'Arguments: boardId, expectedRevision, componentId and key (axis names to values).',
      'Returns: revision after the edit.',
      'Side effects: Removes the selected variant row.',
      'Fails when: canvas.component.in-use if a linked instance selects it, canvas.component.missing if the component is absent, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'delete variant remove preset component styles',
      queries: [
        'Remove the unused compact preset.',
        'Delete the old dark variant of this card.',
      ],
    } },
  },
  'design.component.setVariant': {
    purpose: 'Select an exact variant for one linked instance, or send null to restore its base HTML with the same overrides.',
    description: [
      'Select an exact variant for one linked instance, or send null to restore its base HTML with the same overrides.',
      'Use when: You need one linked element to switch to an existing variant or back to its base.',
      'Don\'t use when: You want to add a preset to the definition. Use design.component.addVariant.',
      'Arguments: boardId, expectedRevision, screenId, handle and key (axis names to values, or null for base).',
      'Returns: revision after the edit.',
      'Side effects: Updates the instance’s variant and rematerializes it with its existing overrides.',
      'Fails when: canvas.component.unbound for an unlinked element, canvas.component.variant for an unavailable variant, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'switch variant choose preset base style',
      queries: [
        'Use the compact version on this button.',
        'Switch this card back to its base style.',
      ],
    } },
  },
  'design.component.list': {
    purpose: 'List board-local component definitions and variant matrices, instances and explicit overrides.',
    description: [
      'List board-local component definitions and variant matrices, instances and explicit overrides.',
      'Use when: You need component IDs, variants or instance overrides before editing.',
      'Don\'t use when: You want board CSS variables. Use design.token.list.',
      'Arguments: boardId.',
      'Returns: revision, components and instances.',
      'Side effects: Reads definitions and linked instances.',
      'Fails when: canvas.board.missing for an unknown board.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'component library reusable elements variants',
      queries: [
        'Show which components this board uses.',
        'What presets are available for this component?',
      ],
    } },
  },
  'design.token.list': {
    purpose: 'List board-local typed CSS variable tokens.',
    description: [
      'List board-local typed CSS variable tokens.',
      'Use when: You need to find available design tokens or their values.',
      'Don\'t use when: You want to change a variable. Use design.token.set.',
      'Arguments: boardId.',
      'Returns: revision and tokens.',
      'Side effects: Reads board-local tokens.',
      'Fails when: canvas.board.missing for an unknown board.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'design tokens color palette CSS variables',
      queries: [
        'Show the shared design colors and spacing.',
        'What design variables can I use?',
      ],
    } },
  },
  'design.token.set': {
    purpose: 'Set a named board-local CSS variable with a color, length or number value.',
    description: [
      'Set a named board-local CSS variable with a color, length or number value.',
      'Use when: You want to define or update a reusable board value.',
      'Don\'t use when: You only need current token names and values. Use design.token.list.',
      'Arguments: boardId, expectedRevision, name, type (color, length or number), and value.',
      'Returns: revision after the edit.',
      'Side effects: Saves or replaces the board token by name.',
      'Fails when: ToolInputError if the name or value is invalid for the type, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'design variable shared color token',
      queries: [
        'Set the shared accent color to blue.',
        'Add a spacing token for cards.',
      ],
    } },
  },
  'design.board.arrange': {
    purpose: 'Arrange board screens, reference images and marks by ID, through the same revision fence as dragging.',
    description: [
      'Arrange board screens, reference images and marks by ID, through the same revision fence as dragging.',
      'Use when: You want to place existing board items at specific positions.',
      'Don\'t use when: You also need to save freehand drawing data. Use design.board.saveLayout.',
      'Arguments: boardId, expectedRevision and items, each with id, x and y and optional scale, width and height.',
      'Returns: revision after the edit.',
      'Side effects: Saves changes to board item positions and geometry.',
      'Fails when: ToolInputError for missing, duplicate or unknown items, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'move board items arrange screens position mockups',
      queries: [
        'Move the mockups side by side.',
        'Place this reference image next to the screen.',
      ],
    } },
  },
  'design.board.saveLayout': {
    purpose: 'Save human board-item layout and free drawing JSON together. Requires the host to authorize direct editing.',
    description: [
      'Save human board-item layout and free drawing JSON together. Requires the host to authorize direct editing.',
      'Use when: You need to persist an item arrangement together with the drawing.',
      'Don\'t use when: You only want to move board items. Use design.board.arrange.',
      'Arguments: boardId, expectedRevision, items (id, x, y and optional scale, width and height) and drawing, an array of drawing objects.',
      'Returns: revision after the edit.',
      'Side effects: Saves arrangement and drawing together.',
      'Fails when: ToolInputError for invalid drawings, conflicting IDs or unknown items, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'save layout freehand drawing board positions',
      queries: [
        'Save the board with my sketches.',
        'Keep this arrangement and the annotations I drew.',
      ],
    } },
  },
  'design.export.png': {
    purpose: 'Render a pinned screen or host-composed board to an opaque PNG artifact reference.',
    description: [
      'Render a pinned screen or host-composed board to an opaque PNG artifact reference.',
      'Use when: You need a PNG export of a screen or a host-composed board.',
      'Don\'t use when: You need a PDF. Use design.export.pdf. For a full-page screen capture with geometry, use design.markup.capture.',
      'Arguments: boardId and expectedRevision. Optional screenId selects an individual screen.',
      'Returns: ref, revision, mime and optional geometry.',
      'Side effects: Publishes PNG bytes through the host output service.',
      'Fails when: canvas.revision.stale if the board changes, canvas.port.missing if export is unavailable, canvas.port.failed if a port fails, or canvas.port.invalid for an invalid result.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'export image PNG design download',
      queries: [
        'Export this screen as a PNG.',
        'Give me an image of the whole board.',
      ],
    } },
  },
  'design.export.pdf': {
    purpose: 'Render a pinned screen or host-composed board to an opaque PDF artifact reference.',
    description: [
      'Render a pinned screen or host-composed board to an opaque PDF artifact reference.',
      'Use when: You need a PDF export of a screen or a host-composed board.',
      'Don\'t use when: You need a PNG image. Use design.export.png.',
      'Arguments: boardId and expectedRevision. Optional screenId selects an individual screen.',
      'Returns: ref, revision, mime and optional geometry.',
      'Side effects: Publishes PDF bytes through the host output service.',
      'Fails when: canvas.revision.stale if the board changes, canvas.port.missing if export is unavailable, canvas.port.failed if a port fails, or canvas.port.invalid for an invalid result.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'export PDF print design document',
      queries: [
        'Export this screen as a PDF.',
        'Save the whole board as a PDF.',
      ],
    } },
  },
  'design.export.svg': {
    purpose: 'Export a pinned screen snapshot SVG to an opaque artifact reference.',
    description: [
      'Export a pinned screen snapshot SVG to an opaque artifact reference.',
      'Use when: You need an SVG snapshot of one saved screen.',
      'Don\'t use when: You need a PNG of the whole board. Use design.export.png.',
      'Arguments: boardId, expectedRevision and screenId.',
      'Returns: ref, revision and mime (image/svg+xml).',
      'Side effects: Publishes SVG bytes through the host output service.',
      'Fails when: canvas.export.mime for an incorrect MIME type, canvas.export.bytes for invalid or oversized bytes, canvas.port.missing for an unavailable port, or canvas.revision.stale if the board changes.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'export SVG screen snapshot vector image',
      queries: [
        'Export this screen as an SVG.',
        'Give me an SVG snapshot of the mockup.',
      ],
    } },
  },
  'design.markup.capture': {
    purpose: 'Render a pinned screen to a full-page PNG reference with CSS-pixel geometry, scale and truncation.',
    description: [
      'Render a pinned screen to a full-page PNG reference with CSS-pixel geometry, scale and truncation.',
      'Use when: You need a full-page screenshot of a design screen with capture geometry.',
      'Don\'t use when: You need a regular board PNG export. Use design.export.png.',
      'Arguments: boardId, expectedRevision and screenId.',
      'Returns: ref, revision, PNG mime and geometry including width, height, scale and truncation.',
      'Side effects: Renders a screen and publishes the PNG through the host output service.',
      'Fails when: canvas.port.invalid for missing or invalid full-page geometry, canvas.port.missing for an unavailable port, canvas.port.failed for a failed port, or canvas.revision.stale if the board changes.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'full-page screenshot capture mockup screen image',
      queries: [
        'Capture the whole screen as an image.',
        'Take a screenshot including everything below the fold.',
      ],
    } },
  },
} satisfies Record<string, Pick<ToolRegistration['descriptor'], 'purpose' | 'description' | 'metadata'>>;
