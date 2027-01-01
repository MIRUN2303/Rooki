/// <reference types="vite/client" />

interface NativeLocationResult {
  ok: boolean;
  latitude?: number;
  longitude?: number;
  accuracy?: number;
  altitude?: number;
  timestamp?: number;
  positionSource?: string;
  permission?: string;
  locationStatus?: string;
  error?: string;
  message?: string;
  elapsedMs?: number;
}

interface RookiDesktopBridge {
  conversation: (data: { user?: string; rooki: string; state?: string }) => void;
  notify: (data: { text: string }) => void;
  setFloatingState: (state: string) => void;
  floatingAudio?: (level: number) => void;
  windowMode: (mode: "full" | "minimized") => void;
  toggleMaximize: () => void;
  maximizeWindow: () => void;
  getNativeLocation?: () => Promise<NativeLocationResult>;
}

interface Window {
  rookiDesktop?: RookiDesktopBridge;
}