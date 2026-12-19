import { nativeKit } from '@jini-ai/ui-kit/react/native';
import type { IconButtonProps } from '../react/kit-components.js';

/** Keep the admin fixture's action port while using the real native button. */
export function NativeAdminIconButton({ onPress, ...props }: IconButtonProps) {
  return <nativeKit.IconButton {...props} onPress={() => onPress?.({})} />;
}
