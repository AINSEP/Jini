import { bindCanvasDesignCommands, type CanvasDesignCommandPorts, type CanvasDesignCommands } from './design-commands.js';
import type { ToolExecutionContext, ToolPolicy, ToolRegistration, ToolRegistry } from '@jini-ai/core';
import type { CanvasTurnStatus } from './contracts.js';
import { commands } from './command-dispatch.js';
import { readBoard } from './commands/export.js';
import { diagnosticLabel, id, invalid, number, only, record, rejectInput, revision, type Input } from './commands/input.js';
import type { CanvasTurn, DesignCanvasDependencies } from './ports.js';
import { designCommandSchemas, type DesignCommandId } from './schemas.js';

const restoreId = 'design.checkpoint.restore';
const removeId = 'design.screen.remove';
const descriptions: Record<DesignCommandId, Pick<ToolRegistration['descriptor'], 'purpose' | 'description' | 'metadata'>> = {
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
  [removeId]: {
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
};

const readOnly: ReadonlySet<DesignCommandId> = new Set([
  'design.checkpoint.list', 'design.checkpoint.diff', 'design.flow.read',
  'design.screen.lint',
  'design.screen.elements', 'design.screen.inspect', 'design.screen.layout', 'design.component.list', 'design.token.list',
]);

function commandInput({ toolId, raw }: { toolId: DesignCommandId; raw: unknown }): Input {
  const input = record(raw);
  only(input, Object.keys(designCommandSchemas[toolId].properties));
  id(input, 'boardId');
  return input;
}

function bindRestore({ policy, now, approvalMs }: { policy: ToolPolicy; now: () => number; approvalMs: number }): {
  policy: ToolPolicy; verify: (context: ToolExecutionContext) => void;
} {
  const bindings = new WeakMap<object, { principalId: string; expiresAt: number }>();
  return {
    policy: {
      authorize: request => {
        const input = commandInput({ toolId: restoreId, raw: request.input });
        id(input, 'checkpointId');
        revision(input);
        // Executor gives the authorization, confirmation and handler the same normalized object.
        // Freeze its primitive target fields before approval so a pending dialog cannot retarget it.
        bindings.set(Object.freeze(input), { principalId: request.principal.id, expiresAt: now() + approvalMs });
        return policy.authorize(request);
      },
    },
    verify: context => {
      const input = record(context.input);
      const binding = bindings.get(input);
      bindings.delete(input);
      if (binding?.principalId !== context.principal.id) invalid('The restore target does not match this approval principal.');
      if (now() >= binding.expiresAt) invalid('The restore approval expired. Read the current revision and request approval again.');
    },
  };
}

function removalInput({ input }: { input: Input }) {
  // Validate the normalized primitives before showing a confirmation prompt.
  const validated = commandInput({ toolId: removeId, raw: input });
  id(validated, 'screenId');
  revision(validated);
  number(validated, 'screenRevision', { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true });
  return { input: validated, notes: [] };
}

function bindRemoval({ policy, now, approvalMs }: { policy: ToolPolicy; now: () => number; approvalMs: number }) {
  // A separate map per registration scopes approval to this tool and canvas.
  const bindings = new WeakMap<object, { principalId: string; expiresAt: number }>();
  return {
    policy: {
      authorize: request => {
        const input = record(request.input);
        // Policy, confirmation and execution share the normalized input in ToolExecutor.
        bindings.set(Object.freeze(input), { principalId: request.principal.id, expiresAt: now() + approvalMs });
        return policy.authorize(request);
      },
    } satisfies ToolPolicy,
    verify: (context: ToolExecutionContext) => {
      const input = record(context.input);
      const binding = bindings.get(input);
      // Consume even a mismatched or expired binding so it cannot be retried.
      bindings.delete(input);
      const screenId = diagnosticLabel(id(input, 'screenId'));
      // The executor carries the authorized principal across the human wait.
      if (binding?.principalId !== context.principal.id) {
        rejectInput('canvas.approval.target', `Removal approval does not cover screen ${screenId} for this principal.`);
      }
      // The handler must still fence approval after waiting for the human response.
      if (now() >= binding.expiresAt) {
        rejectInput('canvas.approval.expired', `Removal approval for ${screenId} expired. Request it again.`);
      }
    },
  };
}

function confirmation(toolId: DesignCommandId, options: Parameters<typeof bindRestore>[0]) {
  // Removal and restore have disjoint one-use bindings even on the same board.
  if (toolId === restoreId) return bindRestore(options);
  if (toolId === removeId) return { ...bindRemoval(options), normalizeInput: removalInput };
  return undefined;
}

function registration({ toolId, dependencies, approvalMs, screenIds }: {
  toolId: DesignCommandId; dependencies: DesignCanvasDependencies; approvalMs: number; screenIds: CanvasDesignCommandPorts['ids'] | undefined;
}): ToolRegistration {
  const approval = confirmation(toolId, { policy: dependencies.policy, now: dependencies.now ?? Date.now, approvalMs });
  const isRead = readOnly.has(toolId);
  return {
    descriptor: {
      id: toolId, ...descriptions[toolId], inputSchema: designCommandSchemas[toolId],
      readOnly: isRead, sideEffects: isRead ? 'none' : 'mutates-durable-state',
      ...(approval ? { requiresConfirmation: true } : {}),
    },
    policy: approval?.policy ?? dependencies.policy,
    // Removal validates all confirmation fields before the executor enters policy.
    ...(approval && 'normalizeInput' in approval ? { normalizeInput: approval.normalizeInput } : {}),
    handler: async context => {
      context.signal.throwIfAborted();
      approval?.verify(context);
      const input = commandInput({ toolId, raw: context.input });
      const boardId = id(input, 'boardId');
      const turn = { boardId, principal: context.principal, run: context.run };
      const board = await readBoard({ dependencies, boardId, signal: context.signal });
      return commands[toolId]({ dependencies, board, input, turn, context, ...(screenIds && { screenIds }) });
    },
  };
}

export interface DesignCanvas {
  readonly commands?: CanvasDesignCommands;
  readonly registrations: readonly ToolRegistration[];
  register(required: { readonly registry: ToolRegistry }): void;
  /** Host lifecycle callback, including after a failed or cancelled turn. */
  finishTurn(required: CanvasTurn & { readonly status: CanvasTurnStatus }): Promise<void>;
}

export interface DesignCanvasOptions {
  /** Maximum HTML code units for host screen.add and screen.update commands. Defaults to 16,000. */
  readonly screenHtmlMaxLength?: number;
  readonly restoreApprovalMs?: number;
  readonly designCommands?: CanvasDesignCommandPorts;
}

export function createDesignCanvas(dependencies: DesignCanvasDependencies, options: DesignCanvasOptions & { designCommands: CanvasDesignCommandPorts }): DesignCanvas & { commands: CanvasDesignCommands };
export function createDesignCanvas(dependencies: DesignCanvasDependencies, options?: DesignCanvasOptions): DesignCanvas;
export function createDesignCanvas(dependencies: DesignCanvasDependencies, { restoreApprovalMs = 120_000, designCommands, screenHtmlMaxLength }: DesignCanvasOptions = {}): DesignCanvas {
  if (typeof dependencies.policy?.authorize !== 'function') invalid('A host authorization policy is required for design commands.');
  if (!Number.isSafeInteger(restoreApprovalMs) || restoreApprovalMs < 1) invalid('The restore approval window must be a positive duration.');
  validateScreenHtmlLimit(screenHtmlMaxLength);
  const keys = Object.keys(designCommandSchemas) as DesignCommandId[];
  const screenIds = designCommands?.ids;
  const registrations = keys.filter(toolId => available({ toolId, dependencies, screenIds }))
    .map(toolId => registration({ toolId, dependencies, approvalMs: restoreApprovalMs, screenIds }));
  return {
    registrations,
    ...(designCommands ? { commands: bindCanvasDesignCommands(dependencies, designCommands, screenHtmlMaxLength) } : {}),
    register: ({ registry }) => { registrations.forEach(entry => registry.register(entry)); },
    finishTurn: turn => dependencies.store.finishTurn(turn),
  };
}

function validateScreenHtmlLimit(limit?: number): void {
  // An invalid configured limit must not accidentally disable validation.
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) invalid('The screen HTML limit must be a positive integer.');
}

const variantWrites: ReadonlySet<DesignCommandId> = new Set([
  'design.component.addVariant', 'design.component.removeVariant', 'design.component.setVariant',
]);

const lifecycleTools: ReadonlySet<DesignCommandId> = new Set(['design.screen.create', 'design.screen.duplicate', 'design.screen.explore', removeId]);

function available({ toolId, dependencies, screenIds }: {
  toolId: DesignCommandId; dependencies: DesignCanvasDependencies; screenIds: CanvasDesignCommandPorts['ids'] | undefined;
}): boolean {
  // Lifecycle tools share the host ID allocator and the revision fence.
  if (lifecycleTools.has(toolId)) return typeof screenIds?.newId === 'function';
  // Variant writes validate authored slots and need the rich HTML analyzer.
  if (variantWrites.has(toolId)) return typeof dependencies.html.analyze === 'function';
  // PNG and PDF renderers do not necessarily support the independent SVG capability.
  if (toolId === 'design.export.svg') return typeof dependencies.render?.renderSvg === 'function' && Boolean(dependencies.output);
  if (toolId.startsWith('design.export.') || toolId === 'design.markup.capture') return Boolean(dependencies.render && dependencies.output);
  return true;
}
