import type { ToolRegistration } from '@jini-ai/core';

export const screenToolDescriptions = {
  'design.screen.create': {
    purpose: 'Create a screen at the origin or a supplied x/y pair using a host-allocated ID.',
    description: [
      'Create a screen at the origin or a supplied x/y pair using a host-allocated ID.',
      'Use when: You have markup for a new screen.',
      'Don\'t use when: You want to copy a screen already on the board. Use design.screen.duplicate.',
      'Arguments: boardId, expectedRevision, title, frame and html. Optional css, viewportWidth, and x and y together.',
      'Returns: revision, screenId and screenRevision.',
      'Side effects: Creates and saves a screen on the board.',
      'Fails when: canvas.port.missing if ID allocation is unavailable, canvas.screen.id if the allocated ID is reserved, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'new screen add design create mockup',
      queries: [
        'Add a new mobile screen for sign-in.',
        'Create a desktop screen on this board.',
      ],
    } },
  },
  'design.screen.explore': {
    purpose: 'Create one to six linked variations beside a revisioned source in one board edit. Outgoing hotspots are optional.',
    description: [
      'Create one to six linked variations beside a revisioned source in one board edit. Outgoing hotspots are optional.',
      'Use when: You want several linked design directions based on one existing screen.',
      'Don\'t use when: You need one copy with a specific position or title. Use design.screen.duplicate.',
      'Arguments: boardId, expectedRevision, screenId, screenRevision and count (1–6). Optional links (none, copy or self).',
      'Returns: revision and screenIds.',
      'Side effects: Creates the variations and their linked component instances in one edit, with hotspots when requested.',
      'Fails when: canvas.screen.capacity if the copies exceed active screen capacity, canvas.screen.link for broken source references, canvas.screen.space if there is no free adjacent position, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'screen variations alternatives explore designs',
      queries: [
        'Make three variations of this screen.',
        'Give me two versions to try beside this one.',
      ],
    } },
  },
  'design.screen.duplicate': {
    purpose: 'Copy a revisioned screen beside the source or at a supplied x/y pair. Components stay linked. Outgoing hotspots are optional.',
    description: [
      'Copy a revisioned screen beside the source or at a supplied x/y pair. Components stay linked. Outgoing hotspots are optional.',
      'Use when: You want a single copy of an existing screen.',
      'Don\'t use when: You want several linked variations at once. Use design.screen.explore.',
      'Arguments: boardId, expectedRevision, screenId and screenRevision. Optional title, links (none, copy or self), and x and y together.',
      'Returns: revision, screenId and screenRevision.',
      'Side effects: Adds a copy and linked component instances to the board, with hotspots when requested.',
      'Fails when: canvas.screen.link for broken source references, canvas.screen.space if there is no free adjacent position, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'copy screen duplicate design version',
      queries: [
        'Make a copy of this screen.',
        'Duplicate the mobile design next to the original.',
      ],
    } },
  },
  'design.screen.remove': {
    purpose: 'Move a screen to Trash and clear its prototype links and component bindings. Requires human approval of this screen and its revisions.',
    description: [
      'Move a screen to Trash and clear its prototype links and component bindings. Requires human approval of this screen and its revisions.',
      'Use when: The user wants to trash a screen and approves removing it.',
      'Don\'t use when: You want to remove only a prototype interaction. Use design.flow.unlink.',
      'Arguments: boardId, expectedRevision, screenId and screenRevision.',
      'Returns: revision and screenId.',
      'Side effects: Moves the screen to Trash and clears associated prototype links and bindings after approval.',
      'Fails when: canvas.approval.target for mismatched approval, canvas.approval.expired for expired approval, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'trash screen remove screen delete mockup',
      queries: [
        'Move this screen to the trash.',
        'Remove the old mockup from this board.',
      ],
    } },
  },
  'design.screen.elements': {
    purpose: 'List the screen revision, stable data-agent-element handles and whether each supports leaf text edits.',
    description: [
      'List the screen revision, stable data-agent-element handles and whether each supports leaf text edits.',
      'Use when: You need an element handle or want to tell which handles allow changing text.',
      'Don\'t use when: You already know the handle and need CSS details. Use design.screen.inspect.',
      'Arguments: boardId and screenId.',
      'Returns: revision, screenRevision and elements with handle and textEditable.',
      'Side effects: Reads screen markup.',
      'Fails when: canvas.screen.missing for an unknown screen or canvas.handle.duplicate for repeated handles.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'find controls editable text element handles',
      queries: [
        'Which text labels can I edit on this screen?',
        'Show the editable elements in this mockup.',
      ],
    } },
  },
  'design.screen.lint': {
    purpose: 'Check authored screen markup, token usage and hotspot references. Reports source and browser check coverage.',
    description: [
      'Check authored screen markup, token usage and hotspot references. Reports source and browser check coverage.',
      'Use when: You need to check a screen or board for issues reported by the design checker.',
      'Don\'t use when: You need details about one known element. Use design.screen.inspect.',
      'Arguments: boardId and optional screenId.',
      'Returns: revision, findings, coverage and truncated.',
      'Side effects: Reads authored design data and checks contrast if the host supplies browser samples.',
      'Fails when: canvas.screen.missing for an unknown screen, canvas.port.invalid for invalid lint output, or canvas.revision.stale if the board changes during checks.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'design check accessibility lint',
      queries: [
        'Check this mockup for accessibility issues.',
        'Look for broken prototype links.',
      ],
    } },
  },
  'design.screen.inspect': {
    purpose: 'Inspect a handled element’s authored inline CSS, board token references and matches, handled ancestry and component instance.',
    description: [
      'Inspect a handled element’s authored inline CSS, board token references and matches, handled ancestry and component instance.',
      'Use when: You need authored styles, referenced tokens, or ancestry for one known element.',
      'Don\'t use when: You want layout and constraints for a whole screen. Use design.screen.layout.',
      'Arguments: boardId, screenId and handle from design.screen.elements.',
      'Returns: Authored element details and measurementCoverage, with computed styles and box when measurement is configured.',
      'Side effects: Reads the screen and optionally measures one element.',
      'Fails when: canvas.handle.missing for an unknown handle, canvas.port.failed or canvas.port.invalid for measurement failures, or canvas.revision.stale if the board changes.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'inspect element styles CSS tokens',
      queries: [
        'Show me what styles this button uses.',
        'Which design tokens does this panel use?',
      ],
    } },
  },
  'design.screen.layout': {
    purpose: 'Read authored layout, recognized constraint anchors and optional measured boxes for one handle or the whole screen.',
    description: [
      'Read authored layout, recognized constraint anchors and optional measured boxes for one handle or the whole screen.',
      'Use when: You want to understand the layout before changing it.',
      'Don\'t use when: You need to set stacking or grid behavior. Use design.screen.setLayout.',
      'Arguments: boardId and screenId, optionally handle to focus on one element.',
      'Returns: revision, entries and measurementCoverage, with computed measurements where supported.',
      'Side effects: Reads authored layout and optionally measures elements.',
      'Fails when: canvas.handle.missing for an unknown handle, canvas.measure.limit when more than 500 handles need measurement, or canvas.port.failed or canvas.port.invalid for measurement failures.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'layout sizing element positions',
      queries: [
        'How is this screen laid out?',
        'Show me how this section is pinned and sized.',
      ],
    } },
  },
  'design.screen.setLayout': {
    purpose: 'Set a handled element’s stack, grid or block layout and optionally its child sizing using bounded CSS values.',
    description: [
      'Set a handled element’s stack, grid or block layout and optionally its child sizing using bounded CSS values.',
      'Use when: You want to arrange a design section as a stack, grid, or block, or change how an item is sized.',
      'Don\'t use when: You need to pin an element relative to its containing block. Use design.screen.setConstraints.',
      'Arguments: boardId, expectedRevision, screenId and handle. Supply container, child or both. container.mode is none, stack or grid. child.sizing is hug, fill or fixed.',
      'Returns: revision after the edit.',
      'Side effects: Edits the authored element’s layout styles.',
      'Fails when: canvas.layout.empty for no layout or sizing, canvas.layout.conflict for incompatible existing styles, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'stack layout grid layout sizing',
      queries: [
        'Stack these elements vertically.',
        'Make this card fill the available width.',
      ],
    } },
  },
  'design.screen.setConstraints': {
    purpose: 'Set absolute horizontal and vertical pins within a CSS containing block, or reset pins with static or relative positioning.',
    description: [
      'Set absolute horizontal and vertical pins within a CSS containing block, or reset pins with static or relative positioning.',
      'Use when: You need to pin an element or reset its existing pins.',
      'Don\'t use when: You want to set stack or grid layout. Use design.screen.setLayout.',
      'Arguments: boardId, expectedRevision, screenId, handle and position. For absolute, pass both horizontal and vertical with pin options. Omit axes for static or relative.',
      'Returns: revision after the edit.',
      'Side effects: Rewrites the applicable authored positioning styles.',
      'Fails when: canvas.constraints.scale if percentage offsets total 100 or more, canvas.layout.conflict for incompatible styles, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'pin element anchors positioning',
      queries: [
        'Pin this button to the bottom.',
        'Center this icon within the containing section.',
      ],
    } },
  },
  'design.screen.patchElement': {
    purpose: 'Edit escaped leaf text or allowlisted layout and spacing styles by stable handle.',
    description: [
      'Edit escaped leaf text or allowlisted layout and spacing styles by stable handle.',
      'Use when: You want to replace safe leaf text or adjust the allowed inline layout styles of an element.',
      'Don\'t use when: You want to change a declared property of a linked component. Use design.component.setProps. To detach a linked instance first, use design.component.detach.',
      'Arguments: boardId, expectedRevision, screenId and handle. Supply text, style or both.',
      'Returns: revision after the edit.',
      'Side effects: Saves the changed screen markup with any supplied text escaped. Editing the root of a linked text component also updates its override.',
      'Fails when: canvas.handle.unsafe for unsafe text or markup ranges, canvas.component.owned for component-owned elements, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'change label edit text adjust spacing',
      queries: [
        'Change the heading to Welcome.',
        'Update the spacing around that label.',
      ],
    } },
  },
  'design.screen.moveElement': {
    purpose: 'Move a screen element by handle while preserving its markup.',
    description: [
      'Move a screen element by handle while preserving its markup.',
      'Use when: You want to reorder or nest existing elements on the same screen.',
      'Don\'t use when: You want to move the entire screen, which uses design.board.arrange.',
      'Arguments: boardId, expectedRevision, screenId, handle, targetHandle and position (before, after, or inside at the end).',
      'Returns: revision after the move.',
      'Side effects: Saves the reordered screen markup. Existing handles move with their elements.',
      'Fails when: canvas.handle.unsafe for invalid placement, canvas.component.owned for changes to linked content, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'move reorder nest screen element by handle',
      queries: ['Move this heading above the image.', 'Move this button into the sidebar.'],
    } },
  },
  'design.screen.setViewport': {
    purpose: 'Set a screen viewport width in CSS pixels without changing board geometry.',
    description: [
      'Set a screen viewport width in CSS pixels without changing board geometry.',
      'Use when: You want to check a screen at a different responsive width.',
      'Don\'t use when: You want to resize or position the board item. Use design.board.arrange.',
      'Arguments: boardId, expectedRevision, screenId and width (integer, 240–4096 CSS pixels).',
      'Returns: revision after the edit.',
      'Side effects: Changes the screen viewport width without changing board geometry.',
      'Fails when: canvas.input.field for invalid width, canvas.screen.missing for an unknown screen, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'viewport responsive width screen preview',
      queries: [
        'Preview this screen at 390 pixels wide.',
        'Set this design to a tablet-sized viewport.',
      ],
    } },
  },
  'design.screen.setGrid': {
    purpose: 'Replace screen layout grids in document CSS pixels. Send an empty array to clear grids.',
    description: [
      'Replace screen layout grids in document CSS pixels. Send an empty array to clear grids.',
      'Use when: You want a column, row or square alignment grid.',
      'Don\'t use when: You want individual alignment guides. Use design.screen.setGuides.',
      'Arguments: boardId, expectedRevision, screenId and grids (up to eight). Supply id and kind for each, with count, margin and gutter for rows or columns, or step for square.',
      'Returns: revision after the edit.',
      'Side effects: Replaces saved screen grids. An empty array clears them.',
      'Fails when: canvas.guides.duplicate for repeated grid IDs, canvas.guides.fit if the tracks cannot fit, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'layout grid columns rows',
      queries: [
        'Add a twelve-column grid on this screen.',
        'Remove the layout grid.',
      ],
    } },
  },
  'design.screen.setGuides': {
    purpose: 'Replace screen alignment guides in document CSS pixels. Send an empty array to clear guides.',
    description: [
      'Replace screen alignment guides in document CSS pixels. Send an empty array to clear guides.',
      'Use when: You want alignment lines at specific positions.',
      'Don\'t use when: You want repeated rows, columns or square grid lines. Use design.screen.setGrid.',
      'Arguments: boardId, expectedRevision, screenId and guides (up to 200). Each has id, axis and position, and may have color.',
      'Returns: revision after the edit.',
      'Side effects: Replaces saved screen guides. An empty array clears them.',
      'Fails when: canvas.guides.duplicate for repeated guide IDs, canvas.input.field for malformed values, or canvas.revision.stale if the board changed.',
    ].join('\n'),
    metadata: { search: {
      keywords: 'alignment guides ruler lines screen guides',
      queries: [
        'Put an alignment guide at the left margin.',
        'Clear the guides from this screen.',
      ],
    } },
  },
} satisfies Record<string, Pick<ToolRegistration['descriptor'], 'purpose' | 'description' | 'metadata'>>;
