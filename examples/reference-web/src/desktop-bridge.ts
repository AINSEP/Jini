import type { PageScreenshotCapture } from '@jini-ai/core/contracts/site/agentic-dom';

export interface JiniPlaygroundDesktopBridge {
  captureScreenshot?(request: { rect?: { x: number; y: number; width: number; height: number }; fullPage?: true }): Promise<PageScreenshotCapture>;
  pickWorkingDirectory(defaultPath?: string): Promise<string | null>;
  normalizeWorkingDirectory(path: string): Promise<string | null>;
  recentDirectories(): Promise<string[]>;
  directoryExists(path: string): Promise<boolean>;
}

declare global {
  interface Window {
    __jiniPlaygroundDesktop?: JiniPlaygroundDesktopBridge;
  }
}

export function getDesktopBridge(): JiniPlaygroundDesktopBridge | undefined {
  return window.__jiniPlaygroundDesktop;
}
