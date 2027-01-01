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

interface BootPrefetchAddress {
  name?: string;
  city?: string;
  region?: string;
  country?: string;
  locality?: string;
  district?: string;
  postalCode?: string;
  street?: string;
}

interface BootPrefetchWeather {
  temp: number;
  condition: string;
  high: number;
  low: number;
  rain: number;
}

interface BootPrefetchResult {
  ok: boolean;
  error?: string | null;
  location: {
    latitude: number;
    longitude: number;
    accuracy: number | null;
    timestamp: number;
    provider: string;
    approximate: boolean;
    permission?: string;
    positionSource?: string | null;
  } | null;
  address: BootPrefetchAddress | null;
  weather: BootPrefetchWeather | null;
}

interface RookiDesktopBridge {
  conversation: (data: { user?: string; rooki: string; state?: string }) => void;
  notify: (data: { text: string }) => void;
  setFloatingState: (state: string) => void;
  floatingAudio?: (level: number) => void;
  onStopTask?: (callback: () => void) => () => void;
  windowMode: (mode: "full" | "minimized") => void;
  toggleMaximize: () => void;
  maximizeWindow: () => void;
  getNativeLocation?: () => Promise<NativeLocationResult>;
  getBootPrefetch?: () => Promise<BootPrefetchResult>;
}

interface Window {
  rookiDesktop?: RookiDesktopBridge;
}