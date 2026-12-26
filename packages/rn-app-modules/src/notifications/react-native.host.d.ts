/**
 * @file Minimal host types for the React Native primitives the thin view uses.
 *
 * `react-native` is an optional host peer: Jini itself never installs it, so the package
 * typechecks the view against this narrow declaration instead of pulling the native dependency
 * tree into the workspace. It is type-only, describes exactly the used surface, and is not a
 * shipped runtime API. A host's real `react-native` types remain authoritative there.
 */
declare module 'react-native' {
  import type { ComponentType, ReactNode } from 'react';

  /** A registered or inline style object. Values are host-defined, so this stays structural. */
  export type HostStyle = Readonly<Record<string, string | number | undefined>>;

  export type HostStyleProp = HostStyle | readonly (HostStyle | null | undefined)[] | null;

  export const View: ComponentType<{ style?: HostStyleProp; children?: ReactNode; testID?: string; accessibilityRole?: string }>;

  export const Text: ComponentType<{ style?: HostStyleProp; children?: ReactNode; numberOfLines?: number; testID?: string; accessibilityRole?: string }>;

  export const ScrollView: ComponentType<{ style?: HostStyleProp; contentContainerStyle?: HostStyleProp; children?: ReactNode; testID?: string }>;

  export const Pressable: ComponentType<{
    style?: HostStyleProp;
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityRole?: string;
    accessibilityState?: Readonly<Record<string, boolean | undefined>>;
    testID?: string;
  }>;

  export const Switch: ComponentType<{ value: boolean; accessibilityLabel?: string; onValueChange?: ((value: boolean) => void) | undefined; disabled?: boolean; testID?: string }>;

  export const ActivityIndicator: ComponentType<{ size?: 'small' | 'large'; color?: string; testID?: string }>;

  export const StyleSheet: { create<T extends object>(styles: T): T };
}
