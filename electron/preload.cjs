/**
 * ROOKI Electron Preload Script
 *
 * Exposes safe IPC bridge to the React renderer.
 * Context isolation is enabled — renderer cannot access Node.js directly.
 */

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rookiDesktop", {
  // TTS
  ttsSpeak: (text, voice, speed) =>
    ipcRenderer.invoke("tts-speak", { text, voice, speed }),

  ttsStop: () =>
    ipcRenderer.invoke("tts-stop"),

  ttsConfigure: (voice, speed) =>
    ipcRenderer.invoke("tts-configure", { voice, speed }),

  ttsDiagnostics: () =>
    ipcRenderer.invoke("tts-diagnostics"),

  ttsPing: () =>
    ipcRenderer.invoke("tts-ping"),

  // Event listeners
  onTtsStatus: (callback) => {
    const listener = (event, data) => callback(data);
    ipcRenderer.on("tts-status", listener);
    return () => ipcRenderer.removeListener("tts-status", listener);
  },

  onTtsEvent: (callback) => {
    const listener = (event, data) => callback(data);
    ipcRenderer.on("tts-event", listener);
    return () => ipcRenderer.removeListener("tts-event", listener);
  },

  // Minimized card (this renderer -> main -> mini card window)
  conversation: (data) =>
    ipcRenderer.send("rooki:conversation", data),

  notify: (data) =>
    ipcRenderer.send("rooki:notification", data),

  setFloatingState: (state) =>
    ipcRenderer.send("rooki:state", state),

  floatingAudio: (level) =>
    ipcRenderer.send("rooki:audio", level),

  onStopTask: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("rooki:stop-task", listener);
    return () => ipcRenderer.removeListener("rooki:stop-task", listener);
  },

  windowMode: (mode) =>
    ipcRenderer.send("rooki:window:mode", mode),

  toggleMaximize: () =>
    ipcRenderer.send("rooki:window:toggle-maximize"),

  maximizeWindow: () =>
    ipcRenderer.send("rooki:window:maximize"),

  // Native OS location (Windows WinRT Geolocator via main process)
  getNativeLocation: () => ipcRenderer.invoke("rooki:location:get"),

  // Boot prefetch started during the loading screen (location + address + weather)
  getBootPrefetch: () => ipcRenderer.invoke("rooki:boot-prefetch"),

  // Platform info
  isDesktop: true,
  platform: process.platform,
});
