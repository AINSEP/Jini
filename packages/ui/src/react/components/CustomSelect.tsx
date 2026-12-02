// NOTE: verified zero real consumers in the vendored source snapshot before
// porting (see `070311a07^:packages/ui/source-map.md` (section "ui-extraction-plan.md §A — flat-group items")) — shipped anyway since it's small,
// self-contained, and correct; a host may still find it useful as a select
// primitive with grouped options and optional portal-rendered menu.
//
// Shape: this file follows the "dumb component + co-located testable hook(s)"
// pattern (see TooltipLayer.tsx). Every seam is exported: pure helpers, the
// `useCustomSelect` hook that owns all state/refs/effects/handlers, the
// `CustomSelectOptionButton` leaf, and the dumb `CustomSelect` render.

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MutableRefObject, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useOverlayContainer } from '../kit.js';
import { useSelectPopover, isSelectEventInside, openSelectOnKey, applySelectNavigationKey, resolveSelectPortalContainer, resolveSelectOriginPage } from './select-popover.js';
import { Icon } from './Icon.js';
import { useCustomSelectOptionRenderer } from './CustomSelect.hooks.js';
import { agentHandleProps } from '@jini-ai/core/agent-handles';
import { useAgentHandle, type AgentControlProps } from '../hooks/useAgentHandle.js';

export interface CustomSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface CustomSelectGroup {
  label: string;
  options: CustomSelectOption[];
}

export type CustomSelectItem = CustomSelectOption | CustomSelectGroup;

export interface CustomSelectProps extends AgentControlProps {
  useAgentHandleHook?: typeof useAgentHandle;
  useOverlayContainerHook?: typeof useOverlayContainer;
  useCustomSelectOriginThemeHook?: typeof useCustomSelectOriginTheme;
  value: string;
  options: CustomSelectItem[];
  onChange: (value: string) => void;
  ariaLabel: string;
  labelledBy?: string;
  // `| undefined` (not just `?`) so a caller under `exactOptionalPropertyTypes`
  // can forward its OWN optional `className` prop straight through without
  // needing a conditional-spread — see `SearchableModelSelect`, this
  // component's first real consumer.
  className?: string | undefined;
  triggerClassName?: string;
  menuClassName?: string;
  disabled?: boolean;
  placeholder?: string;
  portal?: boolean;
  /** Host-owned portal destination; otherwise the nearest native dialog keeps the menu in its top layer.
   * Keep this container outside clipping regions and transformed fixed-position containing blocks.
   */
  portalContainer?: Element | DocumentFragment | null | undefined;
  title?: string;
  onFocus?: () => void;
  /** Extra content rendered inside the menu, above the option list — the seam
   *  `SearchableModelSelect` uses to place a search input inside the popover
   *  without this component needing to know search exists. `undefined`
   *  renders nothing extra, so every existing caller is unaffected. */
  menuHeader?: ReactNode;
  /** Fires whenever the menu's open state changes. Optional: a plain select
   *  has nothing to do with this; `SearchableModelSelect` uses it to focus
   *  its search input and reset the query exactly when the menu opens. */
  onOpenChange?: (open: boolean) => void;
  /** Custom hook override for dependency injection / testing. */
  useCustomSelect?: typeof useCustomSelect;
}

/** Portal-menu geometry, in viewport pixels. */
export interface CustomSelectMenuPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

/** Space between the trigger and the menu. */
export const CUSTOM_SELECT_MENU_GAP = 4;
/** Minimum distance the menu keeps from any viewport edge. */
export const CUSTOM_SELECT_VIEWPORT_PAD = 12;
/** Floor for the menu's computed max-height. */
export const CUSTOM_SELECT_MIN_MENU_HEIGHT = 160;
/** Ceiling for the menu's computed max-height. */
export const CUSTOM_SELECT_MAX_MENU_HEIGHT = 300;
/** When the space below the trigger is under this, the menu may flip above. */
export const CUSTOM_SELECT_FLIP_THRESHOLD = 180;

/** Type guard: is this item a group (has nested `options`) rather than a leaf? */
export function isCustomSelectGroup(item: CustomSelectItem): item is CustomSelectGroup {
  return 'options' in item;
}

/** Flatten grouped/ungrouped items in order, retaining each originating group label. */
export function flattenCustomSelectOptions(items: CustomSelectItem[], _optional: Record<string, never> = {}): (CustomSelectOption & { group?: string })[] {
  return items.flatMap((item) =>
    isCustomSelectGroup(item)
      ? item.options.map((option) => ({ ...option, group: item.label }))
      : [item],
  );
}

/** Pure geometry: given the trigger's rect and the viewport, compute where the
 * portal menu should sit (flipping above the trigger when space below is
 * tight). Extracted from the hook so the branching math is unit-testable. */
export function computeCustomSelectMenuPosition(
  rect: { top: number; bottom: number; left: number; width: number },
  viewport: { width: number; height: number },
): CustomSelectMenuPosition {
  const gap = CUSTOM_SELECT_MENU_GAP;
  const viewportPad = CUSTOM_SELECT_VIEWPORT_PAD;
  const below = viewport.height - rect.bottom - viewportPad;
  const above = rect.top - viewportPad;
  const maxHeight = Math.max(
    CUSTOM_SELECT_MIN_MENU_HEIGHT,
    Math.min(CUSTOM_SELECT_MAX_MENU_HEIGHT, Math.max(below, above) - gap),
  );
  const openAbove = below < CUSTOM_SELECT_FLIP_THRESHOLD && above > below;
  return {
    top: openAbove ? Math.max(viewportPad, rect.top - maxHeight - gap) : rect.bottom + gap,
    left: Math.min(
      Math.max(viewportPad, rect.left),
      Math.max(viewportPad, viewport.width - rect.width - viewportPad),
    ),
    width: rect.width,
    maxHeight,
  };
}

/** Pure keyboard-nav math: the value the active option should move to when the
 * user presses Down (`1`) or Up (`-1`), wrapping around the enabled options.
 * Returns `null` when there is nothing enabled to move to. */
export function nextCustomSelectActiveValue(
  enabledOptions: CustomSelectOption[],
  activeValue: string,
  direction: 1 | -1,
): string | null {
  if (!enabledOptions.length) return null;
  const currentIndex = enabledOptions.findIndex((option) => option.value === activeValue);
  const nextIndex =
    currentIndex < 0
      ? 0
      : (currentIndex + direction + enabledOptions.length) % enabledOptions.length;
  return enabledOptions[nextIndex]!.value;
}

/** Pure: which option should be active when the menu opens — the current value
 * if it maps to an enabled option, else the first enabled option, else none. */
export function resolveInitialCustomSelectActiveValue(
  flatOptions: CustomSelectOption[],
  enabledOptions: CustomSelectOption[],
  value: string,
): string {
  const selectedOption = flatOptions.find((option) => option.value === value && !option.disabled);
  return selectedOption?.value ?? enabledOptions[0]?.value ?? '';
}

export interface CustomSelectActiveReconcileInput {
  open: boolean;
  value: string;
  wasOpen: boolean;
  activeSourceValue: string;
  flatOptions: CustomSelectOption[];
  enabledOptions: CustomSelectOption[];
}

export interface CustomSelectActiveReconcileResult {
  /** New value for the `wasOpen` ref. */
  wasOpen: boolean;
  /** New value for the `activeSourceValue` ref. */
  activeSourceValue: string;
  /** When defined, the active value should be set to this; when `undefined`,
   * the active value is left untouched. */
  nextActiveValue?: string;
}

/** Pure decision for the open/value effect: how to reconcile the active option
 * (and the two tracking refs) when `open` or `value` changes. Kept out of the
 * effect so its "already reconciled" guard is directly unit-testable — that
 * branch is unreachable through the effect's `[open, value]` dependency flow. */
export function reconcileCustomSelectActiveValue(
  input: CustomSelectActiveReconcileInput,
): CustomSelectActiveReconcileResult {
  const { open, value, wasOpen, activeSourceValue, flatOptions, enabledOptions } = input;
  if (!open) {
    return { wasOpen: false, activeSourceValue: value };
  }
  if (wasOpen && activeSourceValue === value) {
    return { wasOpen, activeSourceValue };
  }
  return {
    wasOpen: true,
    activeSourceValue: value,
    nextActiveValue: resolveInitialCustomSelectActiveValue(flatOptions, enabledOptions, value),
  };
}

/** Pure: is a pointerdown target inside the trigger or the (possibly absent)
 * menu? Used to decide whether an outside click should close the menu. */
export function isCustomSelectEventInside({ target, button, menu }: { target: Node; button: HTMLElement | null; menu: HTMLElement | null }, _optional = {}
): boolean {
  return isSelectEventInside({ target, trigger: button, panel: menu });
}

export interface UseCustomSelectParams {
  value: string;
  options: CustomSelectItem[];
  onChange: (value: string) => void;
  portal: boolean;
  placeholder?: string | undefined;
  /** See `CustomSelectProps.onOpenChange`. */
  onOpenChange?: ((open: boolean) => void) | undefined;
}

export interface UseCustomSelectResult {
  /** Colon-free id prefix for the trigger/menu/option ids. */
  idBase: string;
  buttonRef: MutableRefObject<HTMLButtonElement | null>;
  menuRef: MutableRefObject<HTMLDivElement | null>;
  open: boolean;
  activeValue: string;
  position: CustomSelectMenuPosition | null;
  /** Label to show on the trigger (selected option, else placeholder, else value). */
  selectedLabel: string;
  /** Maps each option value to its stable DOM id. */
  optionIdByValue: Map<string, string>;
  /** `aria-activedescendant` for the trigger, or `undefined` when none. */
  activeOptionId: string | undefined;
  /** Recompute the portal menu position from the live trigger rect. */
  updatePosition: () => void;
  /** Commit a value (ignoring missing/disabled), close, and refocus the trigger. */
  choose: (nextValue: string) => void;
  /** Set the active (highlighted) option value. */
  setActiveValue: (value: string) => void;
  /** Toggle the menu open/closed. */
  toggleOpen: () => void;
  /** Full keyboard handler for the trigger button. */
  onButtonKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  /** Escape handler for the menu container — closes even when focus is inside
   *  custom `menuHeader` content. See this function's definition for why
   *  `onButtonKeyDown` alone is not enough. */
  onMenuKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

/**
 * All of CustomSelect's behavior — ids, refs, open/active/position state, the
 * portal-positioning effect, the open/value active-option reconciliation
 * effect, the outside-click + scroll/resize effect, and the choose/keyboard
 * handlers — with no rendering. Exported (with the pure helpers above) so the
 * logic is testable in isolation from the DOM; `CustomSelect` is the dumb
 * consumer.
 */
export function useCustomSelect({ value, options, onChange, portal, placeholder, onOpenChange }: UseCustomSelectParams,
  _optional: Record<string, never> = {},
): UseCustomSelectResult {
  const reactId = useId();
  const idBase = reactId.replace(/:/g, '');
  const popover = useSelectPopover({ measurePosition: ({ trigger }) => computeCustomSelectMenuPosition(
    trigger.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight },
  ) }, { portal, onOpenChange });
  const { open, position, triggerRef: buttonRef, panelRef: menuRef, updatePosition } = popover;
  const active = useCustomSelectActiveState({ value, options, open, idBase });
  const { activeValue, setActiveValue, optionIdByValue, activeOptionId, flatOptions } = active;
  const selected = flatOptions.find((option) => option.value === value);
  const selectedLabel = selected?.label ?? placeholder ?? value;
  return {
    idBase, buttonRef, menuRef, open, activeValue, position, selectedLabel, optionIdByValue,
    activeOptionId, updatePosition, setActiveValue,
    ...customSelectHandlers({ value, onChange, popover, active }),
  };
}

/** Keep highlight reconciliation independent of option-only edits and preserve its open/value lifetime. */
function useCustomSelectActiveState({ value, options, open, idBase }: {
  value: string; options: CustomSelectItem[]; open: boolean; idBase: string;
}, _optional: Record<string, never> = {}) {
  const wasOpenRef = useRef(false);
  const activeSourceValueRef = useRef(value);
  const [activeValue, setActiveValue] = useState(value);
  const flatOptions = useMemo(() => flattenCustomSelectOptions(options), [options]);
  const enabledOptions = useMemo(
    () => flatOptions.filter((option) => !option.disabled),
    [flatOptions],
  );
  const flatOptionsRef = useRef(flatOptions);
  const enabledOptionsRef = useRef(enabledOptions);
  flatOptionsRef.current = flatOptions;
  enabledOptionsRef.current = enabledOptions;
  const optionIdByValue = useMemo(
    () => new Map(flatOptions.map((option, index) => [option.value, `${idBase}-option-${index}`])),
    [flatOptions, idBase],
  );
  const activeOptionId = open && activeValue ? optionIdByValue.get(activeValue) : undefined;

  useEffect(() => {
    const result = reconcileCustomSelectActiveValue({
      open,
      value,
      wasOpen: wasOpenRef.current,
      activeSourceValue: activeSourceValueRef.current,
      flatOptions: flatOptionsRef.current,
      enabledOptions: enabledOptionsRef.current,
    });
    wasOpenRef.current = result.wasOpen;
    activeSourceValueRef.current = result.activeSourceValue;
    if (result.nextActiveValue !== undefined) setActiveValue(result.nextActiveValue);
  }, [open, value]);

  return { activeValue, setActiveValue, flatOptions, enabledOptions, optionIdByValue, activeOptionId };
}

/** Keyboard and choice handlers share the popover's existing dismissal and focus rules. */
function customSelectHandlers({ value, onChange, popover, active }: {
  value: string; onChange: UseCustomSelectParams['onChange'];
  popover: ReturnType<typeof useSelectPopover<CustomSelectMenuPosition>>;
  active: ReturnType<typeof useCustomSelectActiveState>;
}, _optional: Record<string, never> = {}) {
  const { open } = popover;
  const { flatOptions, enabledOptions, activeValue, setActiveValue } = active;
  const choose = (nextValue: string) => {
    const next = flatOptions.find((option) => option.value === nextValue);
    if (!next || next.disabled) return;
    onChange(next.value);
    popover.closePanel({ refocusTrigger: true });
  };

  const moveActive = (direction: 1 | -1) => {
    const next = nextCustomSelectActiveValue(enabledOptions, activeValue, direction);
    if (next !== null) setActiveValue(next);
  };

  const toggleOpen = () => open ? popover.closePanel({ refocusTrigger: false }) : popover.openPanel();

  const onButtonKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (popover.handleDismissKey(event)) return;
    if (openSelectOnKey({ event, open, openPanel: popover.openPanel })) return;
    if (!open) return;
    applySelectNavigationKey({ key: event.key, actions: {
      preventDefault: () => event.preventDefault(), move: moveActive,
      edge: (edge) => setActiveValue((edge === 'first' ? enabledOptions[0] : enabledOptions.at(-1))?.value ?? ''),
      choose: () => choose(activeValue || value),
    } }, { spaceChooses: true });
  };

  // Escape closes even when focus has moved into custom `menuHeader` content
  // (e.g. `SearchableModelSelect`'s search input) — `onButtonKeyDown` alone
  // only fires while the TRIGGER itself has focus, which no longer holds once
  // the operator tabs or clicks into menu content that can actually receive
  // focus (unlike the option buttons, which are `tabIndex={-1}` and never
  // take real focus). Attached to the menu container, not the document, so it
  // never fires for an unrelated Escape press elsewhere on the page.
  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    popover.handleDismissKey(event);
  };

  return { choose, toggleOpen, onButtonKeyDown, onMenuKeyDown };
}

export interface CustomSelectOriginTheme {
  'data-admin-theme'?: string;
  'data-color-scheme'?: string;
  'data-theme'?: string;
}

/** Scheme attributes from one boundary node: canonical `data-color-scheme` wins; a legacy
 * `data-theme` supplies the scheme only when it is `light`/`dark`, but is always mirrored. */
function resolveCustomSelectSchemeAttributes({ canonical, legacy }: {
  canonical: string | null | undefined; legacy: string | null | undefined;
}): Pick<CustomSelectOriginTheme, 'data-color-scheme' | 'data-theme'> {
  const scheme = canonical ?? (legacy === 'light' || legacy === 'dark' ? legacy : undefined);
  return {
    ...(scheme ? { 'data-color-scheme': scheme } : {}),
    ...(canonical || legacy ? { 'data-theme': canonical ?? legacy! } : {}),
  };
}

/** Resolve theme identity and the nearest scheme separately, so a local light pin beats a dark root.
 * @complexity O(d) time, O(1) space for d DOM ancestors. No host-specific theme ids are needed. */
export function resolveCustomSelectOriginTheme({ trigger }: { trigger: HTMLElement | null }, _optional: Record<string, never> = {}): CustomSelectOriginTheme {
  const identity = trigger?.closest('[data-admin-theme]')?.getAttribute('data-admin-theme');
  const boundary = trigger?.closest('[data-color-scheme], [data-theme]');
  return {
    ...(identity ? { 'data-admin-theme': identity } : {}),
    ...resolveCustomSelectSchemeAttributes({
      canonical: boundary?.getAttribute('data-color-scheme'),
      legacy: boundary?.getAttribute('data-theme'),
    }),
  };
}

/**
 * The theme of the place this menu was opened FROM.
 *
 * A portalled menu is a child of `document.body`, so it escapes any `data-theme` set on an ancestor
 * of the trigger — and this package's theming works precisely by declaring `--jini-*` tokens on
 * `[data-theme='light']` / `[data-theme='dark']`. A host that pins a theme on a WRAPPER rather than
 * on `document.documentElement` therefore gets a correctly-themed control and a menu themed by
 * whatever the document happens to be.
 *
 * Measured in a host admin that is light-only and pins `data-theme="light"` on its panel wrapper:
 * on a machine set to dark, the trigger rendered light and its own dropdown rendered dark — one
 * control, two themes, four pixels apart. The host cannot fix that from CSS either, because the
 * tokens resolve on the portal node's ancestors, which it has no way to select.
 *
 * So the menu carries its origin's theme with it. The nearest scheme boundary wins, with
 * canonical `data-color-scheme` taking precedence over legacy `data-theme` on the same node.
 * Theme identity is independent of scheme. Observe the trigger's ancestors while open so a
 * host's live theme/scheme change updates an existing portal too. With neither attribute, leave
 * document-level theming untouched. Only applied when portalling — an inline menu is still
 * inside the subtree and inherits correctly on its own.
 * @complexity O(d) time/observer storage for d ancestors; disposed on close or unmount.
 */
export function useCustomSelectOriginTheme({ buttonRef, open, portal }: {
  buttonRef: MutableRefObject<HTMLButtonElement | null>; open: boolean; portal: boolean;
}, _optional: Record<string, never> = {}): CustomSelectOriginTheme {
  const [attributes, setAttributes] = useState<CustomSelectOriginTheme>({});
  useLayoutEffect(() => {
    if (!open || !portal) return undefined;
    const update = () => {
      const next = resolveCustomSelectOriginTheme({ trigger: buttonRef.current });
      setAttributes((current) => current['data-admin-theme'] === next['data-admin-theme']
        && current['data-color-scheme'] === next['data-color-scheme']
        && current['data-theme'] === next['data-theme'] ? current : next);
    };
    update();
    const observer = new MutationObserver(update);
    // Observe only the origin chain, not portal nodes: copying attributes must not retrigger itself.
    for (let node: HTMLElement | null = buttonRef.current; node; node = node.parentElement) {
      observer.observe(node, { attributes: true, attributeFilter: ['data-admin-theme', 'data-color-scheme', 'data-theme'] });
    }
    return () => observer.disconnect();
  }, [buttonRef, open, portal]);
  return portal ? attributes : {};
}

/** Inline geometry for a portalled menu once it has been measured; an inline menu is laid out by CSS. */
function customSelectMenuStyle({ portal, position }: {
  portal: boolean; position: CustomSelectMenuPosition | null;
}): CSSProperties | undefined {
  return portal && position
    ? {
        top: position.top,
        left: position.left,
        width: position.width,
        maxHeight: position.maxHeight,
      }
    : undefined;
}

/** Where an open menu renders: inline, or portalled only after its first measurement. */
function mountCustomSelectMenu({ menu, portal, position, trigger }: {
  menu: ReactNode; portal: boolean; position: CustomSelectMenuPosition | null; trigger: HTMLElement | null;
}, { container, fallbackContainer }: { container?: Element | DocumentFragment | null | undefined; fallbackContainer?: Element | DocumentFragment | null | undefined } = {}): ReactNode {
  if (!portal) return menu;
  return position ? createPortal(menu, resolveSelectPortalContainer({ trigger }, { container, fallbackContainer })) : null;
}

/** The listbox rows: groups render a labelled block of option buttons, flat options render directly. */
function CustomSelectMenuOptions({ options, value, activeValue, optionIdByValue, onChoose, onActive, base, useCustomSelectOptionRendererHook = useCustomSelectOptionRenderer }: {
  useCustomSelectOptionRendererHook?: typeof useCustomSelectOptionRenderer;
  base: string | undefined;
  options: CustomSelectProps['options'];
  value: string;
  activeValue: string;
  optionIdByValue: Map<string, string>;
  onChoose: (value: string) => void;
  onActive: (value: string) => void;
}) {
  const renderOption = useCustomSelectOptionRendererHook({ base, value, activeValue, optionIdByValue, onChoose, onActive, OptionButton: CustomSelectOptionButton });
  return (
    <>
      {options.map((item) => (isCustomSelectGroup(item) ? (
        <div className="jini-select-group" key={`group:${item.label}`}>
          <div className="jini-select-group-label">{item.label}</div>
          {item.options.map(renderOption)}
        </div>
      ) : renderOption(item)))}
    </>
  );
}

/**
 * Accessible custom `<select>` replacement with grouped options, full keyboard
 * navigation, and an optional portal-rendered menu. All behavior lives in
 * {@link useCustomSelect}; this component only wires the hook's state to the
 * trigger button and the listbox menu.
 */
export function CustomSelect(props: CustomSelectProps) {
  const {
    value, options, onChange, className, disabled = false, placeholder, portal = true, portalContainer, onOpenChange,
    useCustomSelect: useCustomSelectHook = useCustomSelect, useAgentHandleHook = useAgentHandle,
    useOverlayContainerHook = useOverlayContainer, useCustomSelectOriginThemeHook = useCustomSelectOriginTheme,
  } = props;
  const control = useCustomSelectHook({ value, options, onChange, portal, placeholder, onOpenChange });
  const base = useAgentHandleHook(props);
  const overlayContainer = useOverlayContainerHook({});
  const originPage = props['data-agent-page'] ?? resolveSelectOriginPage({ trigger: control.buttonRef.current });
  const originTheme = useCustomSelectOriginThemeHook({ buttonRef: control.buttonRef, open: control.open, portal });
  const menu = <CustomSelectListbox props={props} control={control} base={base} portal={portal}
    originPage={originPage} originTheme={originTheme} />;
  return (
    <div className={['jini-select', className].filter(Boolean).join(' ')}>
      <CustomSelectTrigger props={props} control={control} base={base} disabled={disabled} />
      {control.open ? mountCustomSelectMenu({ menu, portal, position: control.position, trigger: control.buttonRef.current },
        { container: portalContainer, fallbackContainer: overlayContainer }) : null}
    </div>
  );
}

type CustomSelectDisplayInput = { props: CustomSelectProps; control: UseCustomSelectResult; base: string | undefined };

/** Listbox markup retains the trigger's theme, privacy and page context across portals. */
function CustomSelectListbox({ props, control, base, portal, originPage, originTheme }: CustomSelectDisplayInput & {
  portal: boolean; originPage: string | undefined; originTheme: CustomSelectOriginTheme;
}) {
  return (
    <div ref={control.menuRef} id={`${control.idBase}-menu`} onKeyDown={control.onMenuKeyDown}
      {...originTheme} data-agent-page={originPage} data-agent-private={props['data-agent-private']}
      className={['jini-select-menu', portal ? 'portal' : 'inline', props.menuClassName].filter(Boolean).join(' ')}
      role="listbox" aria-label={props.ariaLabel} style={customSelectMenuStyle({ portal, position: control.position })}>
      {props.menuHeader}
      <CustomSelectMenuOptions base={base} options={props.options} value={props.value}
        activeValue={control.activeValue} optionIdByValue={control.optionIdByValue}
        onChoose={control.choose} onActive={control.setActiveValue} />
    </div>
  );
}

/** The combobox trigger keeps its public focus, labeling and styling controls. */
function CustomSelectTrigger({ props, control, base, disabled }: CustomSelectDisplayInput & { disabled: boolean }) {
  return (
    <button ref={control.buttonRef} {...agentHandleProps({}, { base, role: 'field', label: props.ariaLabel })}
      data-agent-private={props['data-agent-private']} data-agent-page={props['data-agent-page']}
      type="button" className={['jini-select-trigger', props.triggerClassName].filter(Boolean).join(' ')}
      role="combobox" value={props.value} aria-haspopup="listbox" aria-expanded={control.open}
      aria-controls={`${control.idBase}-menu`} aria-activedescendant={control.activeOptionId}
      aria-describedby={props.labelledBy} aria-label={`${props.ariaLabel}: ${control.selectedLabel}`}
      disabled={disabled} title={props.title} onClick={control.toggleOpen}
      onKeyDown={control.onButtonKeyDown} onFocus={props.onFocus}>
      <span id={`${control.idBase}-value`} className="jini-select-value">{control.selectedLabel}</span>
      <Icon name="chevron-down" size={14} />
    </button>
  );
}

/** One row in the listbox: a selectable option button that reports hover
 * (activation) and click (choice) back to {@link CustomSelect}. */
export function CustomSelectOptionButton({
  option,
  selected,
  active,
  id,
  onChoose,
  onActive,
  agentHandle,
  useAgentHandleHook = useAgentHandle,
}: {
  useAgentHandleHook?: typeof useAgentHandle;
  agentHandle?: string | false | undefined;
  option: CustomSelectOption;
  selected: boolean;
  active: boolean;
  id: string | undefined;
  onChoose: (value: string) => void;
  onActive: (value: string) => void;
}) {
  const base = useAgentHandleHook({ agentHandle });
  return (
    <button
      {...agentHandleProps({}, { base, role: 'button', label: option.label })}
      id={id}
      type="button"
      className={[
        'jini-select-option',
        selected ? 'selected' : '',
        active ? 'active' : '',
      ].filter(Boolean).join(' ')}
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      disabled={option.disabled}
      onMouseEnter={() => onActive(option.value)}
      onClick={() => onChoose(option.value)}
    >
      <span className="jini-select-option-label">{option.label}</span>
      <span className="jini-select-option-check" aria-hidden>
        <Icon name="check" size={13} />
      </span>
    </button>
  );
}
