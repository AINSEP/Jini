import type { ComponentType, ReactElement, ReactNode, Ref } from 'react';
import type { UserFacingError } from '@jini-ai/core';
import type { Translate } from '@jini-ai/core/text';
import type { ConfirmTone } from './types.js';
import type { AdminTheme, ColorScheme, InfoTipController, KitDictionaries } from './kit.js';
import type { FileDropzoneProps, SearchableModelSelectProps, SecretInputProps, SeeMoreProps } from './kit-ui-types.js';

/* ---------- shared shapes (local; structurally equal to the host kit's) ---------- */
/** Opaque host metadata; implementations spread it onto the documented focus target. */
export type KitAttrs = Readonly<{ id?: string; 'data-jini-part'?: string }>
  & Readonly<Partial<Record<`data-${string}` | `aria-${string}`, string | number | boolean | undefined>>>;
/** The host owns handle validation and its agent runtime. */
export type AgentAttrsPort = (required: { handle: string }, optional?: { role?: 'button' | 'field' | 'select'; label?: string }) => KitAttrs;
type Action = (required: Record<string, never>, optional?: Record<string, never>) => void;
type ValuePort<T> = (required: { value: T }, optional?: Record<string, never>) => void;
type Tone = 'info' | 'success' | 'warning' | 'danger';
interface Base { readonly attrs?: KitAttrs; readonly className?: string; readonly agentHandle?: string | false }

/* ---------- component props: only what admin passes ---------- */
export interface ButtonProps extends Base {
  readonly children?: ReactNode; readonly onPress?: Action; readonly disabled?: boolean; readonly pending?: boolean;
  readonly variant?: 'primary' | 'secondary' | 'danger' | 'warning' | 'ghost'; readonly type?: 'button' | 'submit' | 'reset';
  readonly ref?: Ref<HTMLButtonElement>;
}
export interface IconButtonProps extends ButtonProps { readonly label: string }
export interface TextFieldProps extends Base {
  readonly label: string; readonly value: string; readonly onValueChange: ValuePort<string>;
  readonly disabled?: boolean; readonly required?: boolean; readonly placeholder?: string;
  readonly type?: 'text' | 'password' | 'email' | 'search' | 'url' | 'tel' | 'number'; readonly ref?: Ref<HTMLInputElement>;
}
export interface TextAreaProps extends Base {
  readonly label: string; readonly value: string; readonly onValueChange: ValuePort<string>;
  readonly disabled?: boolean; readonly rows?: number; readonly ref?: Ref<HTMLTextAreaElement>;
}
export interface SelectOption { readonly value: string; readonly label: string; readonly disabled?: boolean }
export interface SelectProps extends Base {
  readonly label: string; readonly value: string; readonly options: readonly SelectOption[];
  readonly onValueChange: ValuePort<string>; readonly disabled?: boolean; readonly ref?: Ref<HTMLSelectElement>;
}
export interface SwitchProps extends Base {
  readonly label: string; readonly checked: boolean; readonly disabled?: boolean;
  readonly onCheckedChange: (required: { checked: boolean }, optional?: Record<string, never>) => void;
}
export interface DialogProps extends Base {
  readonly open: boolean; readonly title: string; readonly children?: ReactNode; readonly onClose: Action;
  readonly pending?: boolean; readonly closeLabel?: string; readonly ref?: Ref<HTMLDialogElement>;
}
/** The host kit's confirm dialog. Admin's own ConfirmDialog (components/ConfirmDialog) is separate. */
export interface KitConfirmDialogProps extends Base {
  readonly open: boolean; readonly title: string; readonly confirmLabel: string; readonly cancelLabel?: string;
  readonly tone?: ConfirmTone; readonly pending?: boolean; readonly consequence?: string; readonly agentMayConfirm?: boolean;
  readonly body?: ReactNode; readonly errorLabel?: string;
  readonly onConfirm: (required: Record<string, never>, optional?: Record<string, never>) => void | Promise<void>;
  readonly onCancel: Action;
  readonly actionAccessibleNames?: { readonly cancel: string; readonly confirm: string };
}
export interface TabItem { readonly id: string; readonly label: string; readonly content: ReactNode; readonly disabled?: boolean; readonly attrs?: KitAttrs }
export interface TabsProps extends Base { readonly label: string; readonly value: string; readonly items: readonly TabItem[]; readonly onValueChange: ValuePort<string> }
export interface MenuItem { readonly id: string; readonly label: string; readonly disabled?: boolean; readonly onPress: Action; readonly attrs?: KitAttrs }
export interface MenuProps extends Base { readonly label: string; readonly items: readonly MenuItem[]; readonly disabled?: boolean }
export interface NoticeProps extends Base { readonly children: ReactNode; readonly tone?: Tone }
export interface SpinnerProps extends Base { readonly label?: string }
export interface BadgeProps extends Base { readonly children: ReactNode; readonly tone?: Tone }
export interface InfoTipProps {
  label: string; agentHandle?: string | false | undefined;
  /** The trigger's accessible name when it differs from the tip text; `descriptionId` ties the tip to a described control. */
  triggerLabel?: string | undefined; descriptionId?: string | undefined;
  placement?: 'top' | 'bottom' | 'inline' | undefined; icon?: ReactNode | undefined;
  /** Replaces the tip's own controller (e.g. a padlock whose press follows a link instead of pinning the tip). */
  useTip?: ((required?: Record<string, never>, optional?: { placement?: 'top' | 'bottom' | undefined }) => InfoTipController) | undefined;
}
type LightboxPart = 'dialog' | 'close' | 'previous' | 'next';
export interface LightboxProps {
  open: boolean; title: string; onClose: () => void; children?: ReactNode;
  index?: number | undefined; count?: number | undefined; onNavigate?: ((index: number) => void) | undefined;
  labels?: Partial<Record<'close' | 'previous' | 'next', string>> | undefined; className?: string | undefined;
  partAttrs?: Partial<Record<LightboxPart, Record<string, string>>> | undefined;
}
/** Option rows for the searchable listbox; `group` runs must arrive ordered. */
export interface WidgetSelectOption { value: string; label: string; group?: string | undefined; badge?: string | undefined; detail?: string | undefined }
export interface WidgetSelectProps {
  value: string; onChange: (value: string) => void; options: WidgetSelectOption[];
  placeholder?: string | undefined; id?: string | undefined; 'aria-label'?: string | undefined;
  disabled?: boolean | undefined; agentHandle?: string | false | undefined; translate?: Translate | undefined;
}
/** `disabled` greys the tab out of the tab order; `dot` marks it (e.g. unsaved or failing), with `dotLabel` as the dot's accessible name. */
export interface TabBarTab {
  readonly id: string; readonly label: string; readonly icon?: ReactNode | undefined; readonly count?: number | undefined; readonly tag?: string | undefined;
  readonly disabled?: boolean | undefined; readonly handle?: string | undefined; readonly handleLabel?: string | undefined;
  readonly dot?: boolean | undefined; readonly dotLabel?: string | undefined;
}
export interface TabBarProps { tabs: readonly TabBarTab[]; activeId: string; onChange: (id: string) => void; ariaLabel: string; containerHandle?: string | undefined }
export interface CanvasEmbedPlaceholderDescriptor { kindLabel: string; identityLabel: string }
export interface CanvasContentWrapperNode { tagName: string; attributes?: Readonly<Record<string, string>> }
export interface CanvasStyling {
  adminTheme?: AdminTheme; colorScheme?: ColorScheme; stylesheets?: readonly string[]; css?: string;
  contentWrapper?: readonly CanvasContentWrapperNode[];
}
/** `flush()` before save/unmount syncs an open rich-text session's pending edit into onChange. */
export interface InteractiveHtmlEditorHandle { flush(): Promise<string | undefined> }
/** Which source element a protected block stands for: its tag, optional id, and occurrence among matches. */
export interface HtmlEditorTarget { occurrenceIndex: number; tagName: string; id?: string }
/** Structural mirror of the editor's options, so a host's editor keeps its HTML-source and error callbacks. */
export interface HtmlEditorProps {
  html: string; onChange: (html: string) => void; className?: string; canvasStyling?: CanvasStyling;
  isProtectedElement?: (el: Element) => boolean;
  describeEmbedPlaceholder?: (el: Element) => CanvasEmbedPlaceholderDescriptor | undefined;
  /** Opens the HTML source for a block the canvas cannot edit visually. */
  onRequestEditHtml?: ((target: HtmlEditorTarget, options: object) => void | Promise<void>) | undefined;
  /** Called when a visual edit cannot be written back to the source (the error carries a `code`). */
  onSerializationError?: ((error: Error & { readonly code: string }) => void) | undefined;
  translate?: Translate | undefined;
  ref?: Ref<InteractiveHtmlEditorHandle>;
}
/**
 * The icon names admin screens render. A closed subset of the host icon set's names, never a
 * general string: the host's Icon accepts only its own names, so `satisfies AdminKit` fails the
 * moment a screen asks for a glyph the host cannot draw. A moved screen that needs another glyph
 * adds its name here.
 */
export type KitIconName =
  | 'alert-triangle' | 'arrow-left' | 'arrow-up' | 'check-long' | 'chevron-down' | 'chevron-right'
  | 'chevron-right-wide' | 'close' | 'folder' | 'image' | 'package-check' | 'package-outline' | 'play'
  | 'plus' | 'puzzle' | 'refresh' | 'settings' | 'storefront' | 'trash-compact' | 'volume'
  // Database, import-export, library, media and skills screens, when they switch to the kit Icon.
  | 'timeline' | 'migrate-forward' | 'tray-export' | 'tray-import' | 'more-horizontal-outline' | 'tray-upload'
  | 'document-lines' | 'tiles-four' | 'picture-frame' | 'video-frame' | 'cloud-outline' | 'bin-lidded' | 'document-marked'
  // The sites list's card badges.
  | 'flag-triangle' | 'star-filled';
type SvgLineCap = 'butt' | 'round' | 'square' | 'inherit';
type SvgLineJoin = 'miter' | 'round' | 'bevel' | 'inherit';
type Booleanish = boolean | 'true' | 'false';
/** The SVG attributes admin's icon call sites pass, line-icon styling included. */
export interface IconProps {
  readonly name: KitIconName; readonly size?: number | string; readonly className?: string | undefined;
  readonly strokeWidth?: number | string | undefined; readonly stroke?: string | undefined; readonly fill?: string | undefined;
  readonly viewBox?: string | undefined; readonly strokeLinecap?: SvgLineCap | undefined; readonly strokeLinejoin?: SvgLineJoin | undefined;
  readonly focusable?: Booleanish | 'auto' | undefined; readonly 'aria-hidden'?: Booleanish | undefined; readonly 'aria-label'?: string | undefined;
}
export interface ErrorNoticeProps {
  readonly failure: UserFacingError; readonly t?: Translate; readonly className?: string; readonly role?: 'alert' | 'status';
  /** The UI library's injectable clipboard write port, for "Copy details" where browser copying is unavailable. */
  readonly clipboard?: { writeText(requiredArgs: { text: string }): Promise<void> };
}
/**
 * A RemixIcon webfont glyph (`ri-<name>`). Unlike `Icon`, the host's own RemixIcon takes any string
 * (it renders whatever `ri-` class it is given), so there is no narrower host name set to pin here.
 */
export interface RemixIconProps { readonly name: string; readonly size?: number; readonly className?: string }
export type KitToastTone = 'default' | 'success' | 'error' | 'loading';
export interface ToastProps {
  readonly message: string; readonly className?: string; readonly details?: string | null; readonly actionLabel?: string | null;
  readonly actionAriaLabel?: string; readonly onAction?: () => void; readonly code?: string | null; readonly ttlMs?: number;
  readonly onDismiss?: () => void; readonly role?: 'status' | 'alert'; readonly tone?: KitToastTone; readonly placement?: 'bottom' | 'top';
}
/** The UI library's locale code (a plain string tag such as `en`). */
export type Locale = string;
/** The UI library's locale provider: admin passes the settings dictionaries and pins the locale. */
export interface I18nProviderProps {
  readonly dictionaries?: KitDictionaries; readonly fallbackLocale?: Locale; readonly initialLocale?: Locale;
  readonly syncDocumentAttributes?: boolean; readonly children: ReactNode;
}
/** One tab of the settings dialog shell: its nav entry plus the panel it shows. */
export interface SettingsDialogTab<TId extends string = string> {
  id: TId; label: string; navHint?: string; title?: string; subtitle?: string; icon?: ReactNode; panel: ReactNode;
}
export interface SettingsDialogShellProps {
  readonly tabs: readonly SettingsDialogTab[]; readonly initialActiveTabId?: string; readonly activeTabId?: string;
  readonly onActiveTabIdChange?: (tabId: string) => void; readonly onClose?: () => void; readonly presentation?: 'modal' | 'inline';
  readonly welcome?: boolean; readonly defaultSidebarCollapsed?: boolean; readonly fullscreenEnabled?: boolean; readonly defaultFullscreen?: boolean;
  readonly chromeExtra?: ReactNode; readonly dialogAriaLabelledBy?: string; readonly className?: string;
  /** Chrome labels the shell renders itself; mirrors the UI owner's `TabbedDialogChromeLabels` (all optional). */
  readonly labels?: SettingsDialogChromeLabels | undefined;
}
/** Kit mirror of the UI shell's chrome labels (kicker, welcome copy, close/fullscreen/sidebar labels). */
export interface SettingsDialogChromeLabels {
  readonly kicker?: string; readonly welcomeKicker?: string; readonly welcomeTitle?: string; readonly welcomeSubtitle?: string;
  readonly closeLabel?: string; readonly fullscreenLabel?: string; readonly exitFullscreenLabel?: string;
  readonly collapseSidebarLabel?: string; readonly expandSidebarLabel?: string; readonly sidebarAriaLabel?: string;
}
/** The shape of `createCodeHighlighter()` from `@jini-ai/ui/renderers`, restated so this package needs no dependency on it. */
export interface KitCodeHighlighter {
  highlight(required: { code: string; lang: string }, optional?: Record<string, never>): Promise<string>;
}
/** Mirrors the UI owner's `CodeWithLines`: highlighting needs both `language` and `highlighter`, else the text is plain. */
export interface CodeWithLinesProps { readonly text: string; readonly wrap?: boolean; readonly language?: string | undefined; readonly highlighter?: KitCodeHighlighter | undefined }
export interface CodeWrapToggleProps { readonly wrap: boolean; readonly onToggle: () => void; readonly t: Translate; readonly agentHandleId: string; readonly className?: string }
export type KitPreviewModalIconName = 'close' | 'chevron-down' | 'fullscreen' | 'fullscreen-exit';
export interface PreviewModalView {
  id: string; label: string; html?: string | null | undefined; error?: string | null | undefined; custom?: ReactNode;
}
export interface PreviewModalSidebar {
  label: string; content: ReactNode; defaultOpen?: boolean | undefined; onToggle?: ((open: boolean) => void) | undefined;
  contentKey?: string | number | undefined;
}
/** The read-only preview modal around admin's code viewers: views, header extras and icon overrides. */
export interface PreviewModalShellProps {
  readonly title: string; readonly subtitle?: string | undefined; readonly views: PreviewModalView[]; readonly initialViewId?: string | undefined;
  readonly onView?: ((viewId: string) => void) | undefined; readonly onClose: () => void; readonly sidebar?: PreviewModalSidebar | undefined;
  readonly designWidth?: number | undefined; readonly headerExtras?: ReactNode; readonly hideSidebarToggle?: boolean | undefined;
  readonly onFullscreenClick?: (() => void) | undefined; readonly onSidebarToggleClick?: ((open: boolean) => void) | undefined;
  readonly icons?: Partial<Record<KitPreviewModalIconName, () => ReactElement>> | undefined; readonly className?: string | undefined;
}

/** Props of the "could not load" box. `message` is what failed; `detail` is the server's own reason. */
export interface LoadFailureNoticeProps {
  readonly message: string;
  readonly error?: unknown;
  readonly detail?: string | undefined;
  readonly onRetry: () => unknown;
  readonly retryLabel: string;
  readonly retryingLabel: string;
  readonly size?: 'page' | 'inline' | undefined;
  readonly className?: string | undefined;
}

export interface AdminKitComponents {
  Button: ComponentType<ButtonProps>; IconButton: ComponentType<IconButtonProps>; TextField: ComponentType<TextFieldProps>;
  TextArea: ComponentType<TextAreaProps>; Select: ComponentType<SelectProps>; Switch: ComponentType<SwitchProps>;
  Dialog: ComponentType<DialogProps>; ConfirmDialog: ComponentType<KitConfirmDialogProps>; Tabs: ComponentType<TabsProps>;
  Menu: ComponentType<MenuProps>; Notice: ComponentType<NoticeProps>; Spinner: ComponentType<SpinnerProps>;
  Badge: ComponentType<BadgeProps>; InfoTip: ComponentType<InfoTipProps>; Lightbox: ComponentType<LightboxProps>;
  WidgetSelect: ComponentType<WidgetSelectProps>; TabBar: ComponentType<TabBarProps>; HtmlEditor?: ComponentType<HtmlEditorProps>;
  ErrorNotice: ComponentType<ErrorNoticeProps>; Icon: ComponentType<IconProps>;
  RemixIcon: ComponentType<RemixIconProps>; Toast: ComponentType<ToastProps>; I18nProvider: ComponentType<I18nProviderProps>;
  SettingsDialogShell: ComponentType<SettingsDialogShellProps>; CodeWithLines: ComponentType<CodeWithLinesProps>;
  CodeWrapToggle: ComponentType<CodeWrapToggleProps>; PreviewModalShell: ComponentType<PreviewModalShellProps>;
  /** A masked password/token/key input with an eye toggle; every `<input>` prop passes through, and the ref reaches the input. */
  SecretInput: ComponentType<SecretInputProps & { ref?: Ref<HTMLInputElement> }>;
  /* settings screens' own slots (x8-w3) */
  /** Clamps long text to N lines with a More/Less toggle. */
  SeeMore: ComponentType<SeeMoreProps>;
  /** A model dropdown with a search box once the list is long enough to need one. */
  SearchableModelSelect: ComponentType<SearchableModelSelectProps>;
  /** A drag/drop/click-to-browse zone that resolves whatever the user hands it to a flat `File[]`. */
  FileDropzone: ComponentType<FileDropzoneProps>;
  /** `@jini-ai/ui/panel-kit`'s LoadFailureNotice. Optional: without it admin draws a plain box. */
  LoadFailureNotice?: ComponentType<LoadFailureNoticeProps>;
}
