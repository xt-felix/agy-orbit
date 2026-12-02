interface WebKitMessageHandler {
  postMessage: (message: unknown) => void;
}

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        agyDesktop?: WebKitMessageHandler;
      };
    };
    __AGY_DESKTOP__?: {
      platform: 'macos';
      version: string;
    };
  }
}

export function isMacDesktopApp(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      (window.__AGY_DESKTOP__?.platform === 'macos' ||
        window.webkit?.messageHandlers?.agyDesktop),
  );
}

export function postDesktopMessage(payload: Record<string, unknown>): boolean {
  try {
    const handler = window.webkit?.messageHandlers?.agyDesktop;
    if (!handler) return false;
    handler.postMessage(payload);
    return true;
  } catch {
    return false;
  }
}

export function notifyDesktop(title: string, body: string): boolean {
  return postDesktopMessage({ type: 'notify', title, body });
}
