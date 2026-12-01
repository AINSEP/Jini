import type { ConfirmDialogProps } from '../types.js';
import { useConfirmFacade } from './ConfirmDialog.hooks.js';
import { renderOverlay } from '../Kit.hooks.js';
export function ConfirmDialog({ useConfirmFacadeHook = useConfirmFacade, ...props }: ConfirmDialogProps & { useConfirmFacadeHook?: typeof useConfirmFacade }) {
  const vm = useConfirmFacadeHook(props);
  return renderOverlay({ container: vm.controller.overlayContainer, children: <span ref={vm.controller.boundaryRef} className="jini-overlay-boundary">
    <vm.Component controller={vm.controller} />
  </span> });
}
