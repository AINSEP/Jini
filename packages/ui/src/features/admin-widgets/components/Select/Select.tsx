import { useOverlayContainer } from '../../../../react/kit.js';
import { useAgentHandle } from '../../../../react/hooks/useAgentHandle.js';
import { resolveSelectPortalContainer, resolveSelectOriginPage } from '../../../../react/components/select-popover.js';
import { createPortal } from "react-dom";
import { agentHandle, agentHandleSegment } from "@jini-ai/core/agent-handles";

import { Fragment } from "react";
import { useSelectDropdown, useSelectOptionRef, groupHeadingAt, type PanelPosition, type SelectOption } from "./Select.hooks.js";

import { type Translate } from '@jini-ai/core/text';
export type { SelectOption };
/** Use this custom listbox when in-panel search is needed: a native OS option list cannot host it.
 * Native selects otherwise avoid the accessibility/behavior tradeoffs of a simulated listbox.
 * JSX stays separate from dropdown state/DOM effects so injected useDropdown can render against a
 * fake without geometry or listeners. The body portal escapes clipping/stacking ancestors;
 * inside a native dialog, a dialog-local portal also keeps options in its top layer and out of
 * the inert page. Hosts can supply a container outside their own clipping regions.
 * Agent selection uses trigger/option clicks rather than native select_option; the -option namespace
 * keeps caller values from colliding with literal segments. Explicit base handles are not silently
 * sanitized: invalid caller choices should fail rather than publish a different handle. */

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string | undefined;
  id?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  disabled?: boolean | undefined;
  /** Additional classes on the trigger button and the portaled menu panel. */
  triggerClassName?: string | undefined;
  menuClassName?: string | undefined;
  /** Injectable state/effect seam; rendering tests need not drive portal positioning or listeners. */
  useDropdown?: typeof useSelectDropdown | undefined;
  agentHandle?: string | false | undefined;
  /** Host-owned portal destination. Defaults to the nearest dialog, kit overlay, then document.body.
   * Within a modal dialog, supply a descendant of that dialog so the panel remains interactive.
   * Keep this container outside scrolling/clipping regions and free of transforms that establish
   * a fixed-position containing block; panel coordinates are viewport-relative.
   * @example <Select {...selectionProps} portalContainer={dialogOverlayElement} /> */
  portalContainer?: Element | DocumentFragment | null | undefined;

  /** Caller-bound translation function; source copy is the default. */
  translate?: Translate | undefined;
}

function SelectOptionRow({
  option,
  index,
  isSelected,
  isHighlighted,
  optionId,
  setOptionRef,
  onHighlight,
  onSelect,
  agentHandle: optionHandle,
}: {
  option: SelectOption;
  index: number;
  isSelected: boolean;
  isHighlighted: boolean;
  optionId: string;
  setOptionRef: (index: number, el: HTMLLIElement | null) => void;
  onHighlight: (index: number) => void;
  onSelect: (option: SelectOption) => void;
  agentHandle?: string | false | undefined;
}) {
  return (
    <li
      ref={(el) => setOptionRef(index, el)}
      id={optionId}
      role="option"
      aria-selected={isSelected}
      className={`jini-ui-select-option${isSelected ? " is-selected" : ""}${isHighlighted ? " is-highlighted" : ""}`}
      onMouseEnter={() => onHighlight(index)}
      onClick={() => onSelect(option)}
      {...(optionHandle ? agentHandle({ handle: optionHandle }, { role: "button", label: option.label }) : {})}
    >
      <span className="jini-ui-select-option-text">
        <span className="select-option-label">{option.label}</span>
        {option.detail ? <span className="select-option-detail jini-ui-select-option-detail">{option.detail}</span> : null}
      </span>
      {option.badge ? <span className="select-option-badge">{option.badge}</span> : null}
      {isSelected ? (
        <svg className="jini-ui-select-option-check" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3.5 8.5 6.5 11.5 12.5 4.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : null}
    </li>
  );
}

function SelectPanel(props: {
  controller: ReturnType<typeof useSelectDropdown>;
  position: PanelPosition;
  page: string | undefined;
  menuClassName: SelectProps['menuClassName'];
  value: string;
  setOptionRef: ReturnType<typeof useSelectOptionRef>;
  searchHandle?: string | undefined;
  optionHandles?: readonly string[] | undefined;
  t: Translate;
}) {
  const { panelRef, handlePanelKeyDown } = props.controller;
  const { position, page, searchHandle } = props;
  const searchHandleProps = searchHandle ? agentHandle({ handle: searchHandle }, { role: "field", label: "Search the option list" }) : {};
  return (
    <div
      ref={panelRef}
      data-agent-page={page}
      className={selectClassName("jini-ui-select-panel", props.menuClassName)}
      style={{ left: position.left, width: position.width, top: position.top, bottom: position.bottom, maxHeight: position.maxHeight }}
      tabIndex={-1}
      onKeyDown={handlePanelKeyDown}
    >
      {renderSelectSearch(props, searchHandleProps)}
      {renderSelectOptions(props)}
    </div>
  );
}

function renderSelectSearch(
  { controller: { showSearch, searchInputRef, query, setQuery }, t }: Parameters<typeof SelectPanel>[0],
  searchHandleProps: Record<string, unknown>,
): React.ReactNode {
  return showSearch ? (
        <input
          ref={searchInputRef}
          type="text"
          className="jini-ui-select-search"
          aria-label={t("Search options")}
          placeholder={t("Search…")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          {...searchHandleProps}
        />
      ) : null;
}

function renderSelectOptions(
  { controller: { listboxId, filtered, highlightedIndex, optionId, setHighlightedIndex, selectOption }, value, setOptionRef, optionHandles, t }: Parameters<typeof SelectPanel>[0],
): React.JSX.Element {
  return (
      <ul className="jini-ui-select-list" role="listbox" id={listboxId}>
        {filtered.length === 0 ? (
          <li className="jini-ui-select-empty" role="presentation">
            {t("No matches")}
          </li>
        ) : (
          filtered.map((option, index) => (
            <Fragment key={option.value}>
              {groupHeadingAt({ options: filtered, index }) ? (
                <li className="select-group-label" role="presentation">{option.group}</li>
              ) : null}
              <SelectOptionRow
                option={option}
                index={index}
                isSelected={option.value === value}
                isHighlighted={index === highlightedIndex}
                optionId={optionId(index)}
                setOptionRef={setOptionRef}
                onHighlight={setHighlightedIndex}
                onSelect={selectOption}
                agentHandle={optionHandles?.[index]}
              />
            </Fragment>
          ))
        )}
      </ul>
  );
}

export function resolveSelectTriggerLabel({ selectedOption, placeholder }: { selectedOption: SelectOption | null; placeholder: string | undefined }, { t = (key) => key }: { t?: Translate | undefined } = {}
): { text: string; className: string } {
  if (selectedOption) return { text: selectedOption.label, className: "jini-ui-select-trigger-label" };
  return { text: placeholder ?? t("Select…"), className: "jini-ui-select-trigger-label is-placeholder" };
}

/** Hooks Select calls; defaults to the real ones, a test hands in fakes. */
export const defaultSelectHooks = { useAgentHandle, useOverlayContainer, useSelectOptionRef };
type SelectHooks = typeof defaultSelectHooks;

function selectClassName(base: string, extra: string | undefined): string {
  return extra ? `${base} ${extra}` : base;
}

/** Controlled searchable listbox with viewport positioning, dialog-local portals and keyboard navigation. */
export function Select({ hooks = defaultSelectHooks, useDropdown = useSelectDropdown, ...props }: SelectProps & { hooks?: SelectHooks | undefined }) {
  const { value, onChange, options, placeholder, id, disabled, agentHandle: suppliedBase, translate } = props;
  const t = translate ?? ((key: string) => key);
  const base = hooks.useAgentHandle({ agentHandle: suppliedBase });
  const overlayContainer = hooks.useOverlayContainer({});
  const ariaLabel = props["aria-label"];
  const ariaLabelledBy = props["aria-labelledby"];

  const controller = useDropdown({ value, onChange, options }, { disabled });
  const { open, highlightedIndex, triggerRef, optionRefs, listboxId, filtered, selectedOption,
    openPanel, closePanel, handleTriggerKeyDown, optionId } = controller;

  const setOptionRef = hooks.useSelectOptionRef({ optionRefs });

  const triggerLabel = resolveSelectTriggerLabel({ selectedOption: selectedOption, placeholder: placeholder }, { t: t });
  const activeDescendant = open && highlightedIndex >= 0 ? optionId(highlightedIndex) : undefined;
  // One handle per FILTERED option, recomputed as the search query narrows the list — an option
  // dropped by the current query has no rendered row to attach a handle to, so it is simply absent
  // this render rather than holding a handle nothing resolves to. `undefined` (not an empty array)
  // when `base` is explicitly opted out, so `SelectPanel` can tell "opted out" apart from "no options match".
  const optionHandles = base ? filtered.map((option) => `${base}-option-${agentHandleSegment({ value: option.value })}`) : undefined;

  return (
    <>
      {renderSelectTrigger({ triggerRef, id, open, listboxId, activeDescendant, ariaLabel, ariaLabelledBy, disabled, closePanel, openPanel, handleTriggerKeyDown, base, placeholder, triggerLabel, triggerClassName: props.triggerClassName })}
      {renderSelectPortal(
        controller,
        { value, setOptionRef, base, optionHandles, t, portalContainer: props.portalContainer, overlayContainer, menuClassName: props.menuClassName },
      )}
    </>
  );
}

function renderSelectTrigger({
  triggerRef, id, open, listboxId, activeDescendant, ariaLabel, ariaLabelledBy, disabled,
  closePanel, openPanel, handleTriggerKeyDown, base, placeholder, triggerLabel, triggerClassName,
}: Pick<ReturnType<typeof useSelectDropdown>, 'triggerRef' | 'open' | 'listboxId' | 'closePanel' | 'openPanel' | 'handleTriggerKeyDown'> & {
  id: SelectProps['id']; activeDescendant: string | undefined; ariaLabel: string | undefined;
  ariaLabelledBy: string | undefined; disabled: SelectProps['disabled']; base: string | undefined;
  triggerClassName: SelectProps['triggerClassName'];
  placeholder: SelectProps['placeholder']; triggerLabel: ReturnType<typeof resolveSelectTriggerLabel>;
}): React.JSX.Element {
  return (
      <button
        type="button"
        ref={triggerRef}
        id={id}
        className={selectClassName("jini-ui-select-trigger", triggerClassName)}
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={activeDescendant}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        disabled={disabled}
        onClick={() => (open ? closePanel({ refocusTrigger: false }) : openPanel())}
        onKeyDown={handleTriggerKeyDown}
        {...(base ? agentHandle({ handle: base }, { role: "button", label: ariaLabel ?? placeholder ?? "Select an option" }) : {})}
      >
        <span className={triggerLabel.className}>{triggerLabel.text}</span>
        <span className="jini-ui-select-trigger-chevron" aria-hidden="true" />
      </button>
  );
}

function renderSelectPortal(
  controller: ReturnType<typeof useSelectDropdown>,
  { value, setOptionRef, base, optionHandles, t, portalContainer, overlayContainer, menuClassName }: {
    value: string; setOptionRef: ReturnType<typeof useSelectOptionRef>; base: string | undefined;
    optionHandles: readonly string[] | undefined; t: Translate; portalContainer: SelectProps['portalContainer'];
    menuClassName: SelectProps['menuClassName'];
    overlayContainer: ReturnType<typeof useOverlayContainer>;
  },
): React.ReactNode {
  const { open, position, triggerRef } = controller;
  return open && position
        ? createPortal(
            <SelectPanel
              controller={controller}
              menuClassName={menuClassName}
              position={position}
              page={resolveSelectOriginPage({ trigger: triggerRef.current })}
              value={value}
              setOptionRef={setOptionRef}
              searchHandle={base ? `${base}-search` : undefined}
              optionHandles={optionHandles}
              t={t}
            />,
            resolveSelectPortalContainer({ trigger: triggerRef.current }, { container: portalContainer, fallbackContainer: overlayContainer })
          )
        : null;
}
