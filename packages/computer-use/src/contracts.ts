/** Product-neutral computer-use data shapes. No host channels or IPC types live here. */
export type ComputerApp = { id: string; name: string };
export type ComputerProviderApp = ComputerApp & { identity: string };
export type ComputerWindow = { id: string; title: string };
export type ComputerTarget = { app: string; window: string };
export type ComputerPoint = { x: number; y: number };
export type ComputerElement = {
  id: string; parent?: string; depth: number; role: string; label: string; description?: string; value?: string;
  protected?: boolean; enabled?: boolean; textEntry?: boolean; web?: boolean;
};
export type ComputerSnapshot = { title: string; elements: ComputerElement[]; complete: boolean };
export type ComputerImage = { mimeType: 'image/png' | 'image/jpeg'; data: string };
export type ComputerKey = 'left' | 'right' | 'up' | 'down' | 'home' | 'end' | 'pageup' | 'pagedown';
export type ComputerDirection = 'up' | 'down' | 'left' | 'right';

export type ComputerUseCapabilities = Readonly<{
  screenshot: boolean; accessibility: boolean; listApps: boolean; listWindows: boolean; focusApp: boolean;
  click: boolean; doubleClick: boolean; type: boolean; key: boolean; scroll: boolean; drag: boolean;
  waitFor: boolean; readClipboard: boolean;
}>;

export type ComputerUseProviderOption = { id: string; label: string; implemented: boolean };
export type ComputerUseAudit = {
  id: string; at: number; operation: string; app: string; status: string; thumbnail: string | null;
};
export type ComputerUseState = {
  enabled: boolean; native: boolean; active: boolean; provider: string; providers: ComputerUseProviderOption[];
  grants: ComputerApp[]; notice: string | null; hotkey: string | null;
};

export type LoginCredentials = { username?: string; password?: string };
export type LoginFillResult = {
  status: 'filled' | 'submitted' | 'origin_mismatch' | 'unavailable' | 'human_action_required';
  reason?: string;
  instruction?: string;
};
export type LoginTarget = {
  origin: string;
  fill(credentials: LoginCredentials, signal: AbortSignal): Promise<LoginFillResult>;
};
export type ComputerLoginInput = {
  app: string; window: string; usernameElement?: string | undefined; passwordElement?: string | undefined;
};
export type ComputerLoginView = {
  status: 'login_required'; site: string; controls: { id: string; role: string }[]; computer: ComputerTarget;
};
