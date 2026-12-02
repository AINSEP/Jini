/** Custom-content preview chrome; hosts own content rendering and status UI. */
import type { ReactElement, ReactNode } from 'react';
import { useT } from '../../../react/i18n.js';
import { usePreviewModalShell, type PreviewModalShellController } from '../hooks/usePreviewModalShell.js';
import { DEFAULT_PREVIEW_MODAL_ICONS, type PreviewModalIconName } from './icons.js';

export interface PreviewModalView {
  id: string;
  label: string;
  custom?: ReactNode;
}

export interface PreviewModalShellProps {
  title: string;
  subtitle?: string | undefined;
  views: PreviewModalView[];
  initialViewId?: string | undefined;
  onView?: ((viewId: string) => void) | undefined;
  onClose: () => void;
  headerExtras?: ReactNode;
  icons?: Partial<Record<PreviewModalIconName, () => ReactElement>> | undefined;
  className?: string | undefined;
  useTHook?: typeof useT;
  usePreviewModalShellHook?: typeof usePreviewModalShell;
}

type ShellController = PreviewModalShellController<PreviewModalView>;
type ShellIcons = Record<PreviewModalIconName, () => ReactElement>;

export function PreviewModalShell({
  title, subtitle, views, initialViewId, onView, onClose, headerExtras,
  icons: iconOverrides, className,
  useTHook = useT, usePreviewModalShellHook = usePreviewModalShell,
}: PreviewModalShellProps) {
  const t = useTHook();
  const icons = { ...DEFAULT_PREVIEW_MODAL_ICONS, ...iconOverrides };
  const controller = usePreviewModalShellHook({ views, initialViewId, onView, onClose });
  return (
    <ShellBackdrop title={title} className={className} onClose={onClose} t={t}>
      <div
        style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%' }}
        data-preview-modal=""
        data-preview-modal-fullscreen={controller.fullscreen ? 'true' : 'false'}
      >
        <ShellHeader title={title} subtitle={subtitle} views={views} controller={controller}
          icons={icons} headerExtras={headerExtras} onClose={onClose} t={t} />
        <ShellStage controller={controller} icons={icons} t={t} />
      </div>
    </ShellBackdrop>
  );
}

function ShellBackdrop({ title, className, onClose, t, children }: {
  title: string; className: string | undefined; onClose: () => void;
  t: ReturnType<typeof useT>; children: ReactNode;
}) {
  return (
    <div
      className={className}
      role="dialog"
      aria-modal="true"
      aria-label={t('{title} preview', { title })}
      style={{ position: 'fixed', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      data-preview-modal-backdrop=""
      onClick={(event) => {
        // Descendant clicks bubble through the backdrop without dismissing the modal.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {children}
    </div>
  );
}

function ShellHeader({ title, subtitle, views, controller, icons, headerExtras, onClose, t }: {
  title: string; subtitle: string | undefined; views: PreviewModalView[];
  controller: ShellController; icons: ShellIcons; headerExtras: ReactNode;
  onClose: () => void; t: ReturnType<typeof useT>;
}) {
  return (
    <header style={{ display: 'flex', alignItems: 'center', gap: 12 }} data-preview-modal-header="">
      <div data-preview-modal-title-block="">
        <div data-preview-modal-title="">{title}</div>
        {subtitle ? <div data-preview-modal-subtitle="">{subtitle}</div> : null}
      </div>
      {views.length > 1 ? <TabBar views={views} controller={controller} /> : null}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }} data-preview-modal-actions="">
        {headerExtras}
      </div>
      <button type="button" onClick={() => onClose()} title={t('Close preview')} aria-label={t('Close')} data-preview-modal-close="">
        {icons.close()}
      </button>
    </header>
  );
}

function ShellStage({ controller, icons, t }: {
  controller: ShellController; icons: ShellIcons; t: ReturnType<typeof useT>;
}) {
  const view = controller.activeView;
  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 0 }} data-preview-modal-stage="" ref={controller.stageRef}>
      <div style={{ position: 'relative', flex: 1, minWidth: 0 }} data-preview-modal-stage-frame="">
        <FullscreenButton controller={controller} icons={icons} t={t} />
        {view && view.custom !== null && view.custom !== undefined ? (
          <div data-preview-modal-stage-custom="">{view.custom}</div>
        ) : null}
      </div>
    </div>
  );
}

function TabBar({ views, controller }: { views: PreviewModalView[]; controller: ShellController }) {
  return (
    <div role="tablist" style={{ display: 'flex', gap: 4 }} data-preview-modal-tabs="">
      {views.map((v) => (
        <button
          key={v.id}
          type="button"
          role="tab"
          aria-selected={controller.activeId === v.id}
          data-preview-modal-tab={controller.activeId === v.id ? 'active' : ''}
          onClick={() => controller.setActiveId(v.id)}
        >
          {v.label}
        </button>
      ))}
    </div>
  );
}

function FullscreenButton({
  controller,
  icons,
  t,
}: {
  controller: ShellController;
  icons: ShellIcons;
  t: ReturnType<typeof useT>;
}) {
  const label = controller.fullscreen ? t('Exit fullscreen') : t('Fullscreen');
  return (
    <button
      type="button"
      onClick={() => {
        if (controller.fullscreen) controller.exitFullscreen();
        else controller.enterFullscreen();
      }}
      title={label}
      aria-label={label}
      data-preview-modal-stage-fullscreen=""
    >
      {controller.fullscreen ? icons['fullscreen-exit']() : icons.fullscreen()}
    </button>
  );
}
