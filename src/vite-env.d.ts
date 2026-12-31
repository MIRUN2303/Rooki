/// <reference types="vite/client" />

interface RookiDesktopBridge {
  conversation: (data: { user?: string; rooki: string; state?: string }) => void;
  notify: (data: { text: string }) => void;
  setFloatingState: (state: string) => void;
  floatingAudio?: (level: number) => void;
  windowMode: (mode: "full" | "minimized") => void;
  toggleMaximize: () => void;
  maximizeWindow: () => void;
}

interface Window {
  rookiDesktop?: RookiDesktopBridge;
}