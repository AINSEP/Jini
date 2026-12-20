import axe from 'axe-core';
import { rejectInput } from '../../commands/input.js';
import { maxAuditViolations, type CanvasAuditViolation } from '../../ports.js';
import type { BrowserAuditPort } from '../browser-capture/contrast.js';

function uniqueHandles(document: Document, signal: AbortSignal): Map<string, Element | null> {
  const handles = new Map<string, Element | null>();
  for (const element of document.querySelectorAll('[data-agent-element]')) {
    signal.throwIfAborted();
    const handle = element.getAttribute('data-agent-element')!;
    // Ambiguous and invalid values cannot address an audit finding.
    if (handle.trim() && handle.length <= 300 && !/\p{Cc}/u.test(handle)) {
      handles.set(handle, handles.has(handle) ? null : element);
    }
  }
  return handles;
}

function nodeHandle(node: Element | undefined, handles: ReadonlyMap<string, Element | null>): string | undefined {
  const handle = node?.getAttribute('data-agent-element');
  // Match the actual returned node by identity. Selectors and HTML snippets cannot prove ownership.
  return handle && handles.get(handle) === node ? handle : undefined;
}

/** Bind the optional accessibility engine to the script-disabled offline frame. */
export function createAxeAudit(): BrowserAuditPort {
  type Initialize = (view: Window, module: { exports: typeof axe }) => void;
  let initialize: Initialize | undefined;
  return {
    async run({ document, signal }) {
      signal.throwIfAborted();
      const view = document.defaultView;
      // The adapter needs an attached viewport to run layout-based rules.
      if (!view) rejectInput('canvas.port.invalid', 'audit requires an offline document with a viewport.');
      // Axe binds DOM globals at initialization. Compile only the installed peer's source in the
      // host realm so the offline window supplies DOM APIs without executing a frame script.
      // Defer this to the audit so a host policy failure uses the same error and cleanup path.
      initialize ??= new Function('window', 'module', axe.source) as Initialize;
      const module = { exports: axe };
      initialize(view, module);
      const { violations } = await module.exports.run(document, { elementRef: true, iframes: false, resultTypes: ['violations'] });
      signal.throwIfAborted();
      const handles = uniqueHandles(document, signal);
      const rows: CanvasAuditViolation[] = [];
      for (const { id: rule, nodes } of violations) {
        for (const { element } of nodes) {
          // Reject oversized results before allocating the next finding.
          if (rows.length === maxAuditViolations) rejectInput('canvas.lint.limit', 'Audit exceeds 500 node violations.');
          const handle = nodeHandle(element, handles);
          rows.push(handle === undefined ? { rule } : { rule, handle });
        }
      }
      return rows;
    },
  };
}
