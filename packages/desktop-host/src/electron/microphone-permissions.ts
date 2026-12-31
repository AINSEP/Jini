/**
 * @file Microphone permission for an Electron session. Electron grants every permission request
 * when no handler is set, the camera included. This limits `media` to audio for the app's own main
 * frame and leaves every other permission as the host had it. Electron holds only one handler of
 * each kind, so a host with its own passes them here instead of setting them on the session.
 */

interface PermissionDetails {
  mediaTypes?: readonly string[] | undefined;
  mediaType?: string | undefined;
  isMainFrame?: boolean | undefined;
  requestingUrl?: string | undefined;
}

type RequestHandler = (webContents: unknown, permission: string, callback: (granted: boolean) => void, details: PermissionDetails) => void;
type CheckHandler = (webContents: unknown, permission: string, requestingOrigin: string, details: PermissionDetails) => boolean;

/** The two methods used of Electron's `Session`. Method syntax, so the real one is assignable. */
export interface PermissionSession {
  setPermissionRequestHandler(handler: RequestHandler): void;
  setPermissionCheckHandler(handler: CheckHandler): void;
}

export interface MicrophonePermissionHandlers {
  /** Decides every permission except `media`. Electron's default, allow, when absent. */
  requestHandler?: RequestHandler | undefined;
  checkHandler?: CheckHandler | undefined;
}

type IsTrustedFrame = (required: { frameUrl: string }) => boolean;

function isOwnMainFrame(details: PermissionDetails | undefined, isTrustedFrame: IsTrustedFrame): boolean {
  if (details?.isMainFrame !== true || !details.requestingUrl) return false;
  return isTrustedFrame({ frameUrl: details.requestingUrl });
}

function isAudioOnly(mediaTypes: readonly string[] | undefined): boolean {
  return mediaTypes?.length === 1 && mediaTypes[0] === "audio";
}

export function installMicrophonePermissions(
  { session, isTrustedFrame }: { session: PermissionSession; isTrustedFrame: IsTrustedFrame },
  { requestHandler, checkHandler }: MicrophonePermissionHandlers = {},
): void {
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission === "media") return callback(isAudioOnly(details?.mediaTypes) && isOwnMainFrame(details, isTrustedFrame));
    if (requestHandler) return requestHandler(webContents, permission, callback, details);
    callback(true);
  });
  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (permission === "media") return details?.mediaType !== "video" && isOwnMainFrame(details, isTrustedFrame);
    return checkHandler ? checkHandler(webContents, permission, requestingOrigin, details) : true;
  });
}
