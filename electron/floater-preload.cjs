/**
 * ROOKI Floating Mini Window — preload bridge.
 * The floater is a thin presentation surface: it only renders what the main
 * renderer already produced. No brain here.
 */

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rookiFloat", {
  // settings (size / opacity / conversation opacity / fade)
  settingsGet: () => ipcRenderer.invoke("rooki:settings:get"),
  onSettings: (cb) => {
    const listener = (_e, s) => cb(s);
    ipcRenderer.on("rooki:settings", listener);
    return () => ipcRenderer.removeListener("rooki:settings", listener);
  },
  // current exchange (user utterance + ROOKI reply + full recent history)
  onConv: (cb) => {
    const listener = (_e, c) => cb(c);
    ipcRenderer.on("rooki:conv", listener);
    return () => ipcRenderer.removeListener("rooki:conv", listener);
  },
  // full recent conversation history (sent when the card finishes loading)
  onHistory: (cb) => {
    const listener = (_e, list) => cb(list);
    ipcRenderer.on("rooki:history", listener);
    return () => ipcRenderer.removeListener("rooki:history", listener);
  },
  // state (idle / listening / thinking / speaking / notice / error)
  onState: (cb) => {
    const listener = (_e, s) => cb(s);
    ipcRenderer.on("rooki:state", listener);
    return () => ipcRenderer.removeListener("rooki:state", listener);
  },
  // live mic/voice level 0..1 for the audio wave rings
  onAudio: (cb) => {
    const listener = (_e, v) => cb(v);
    ipcRenderer.on("rooki:audio", listener);
    return () => ipcRenderer.removeListener("rooki:audio", listener);
  },
  // notification (reminder fired, task finished, …)
  onNotify: (cb) => {
    const listener = (_e, n) => cb(n);
    ipcRenderer.on("rooki:notify", listener);
    return () => ipcRenderer.removeListener("rooki:notify", listener);
  },
  // commands the floater can issue back to main
  modeGet: () => ipcRenderer.invoke("rooki:mode:get"),
  restore: () => ipcRenderer.send("rooki:floating:restore"),
  maximize: () => ipcRenderer.send("rooki:floating:maximize"),
  menu: () => ipcRenderer.send("rooki:floating:menu"),
  stop: () => ipcRenderer.send("rooki:floating:stop"),
  expand: (open) => ipcRenderer.send("rooki:floating:expand", !!open),
  onExpand: (cb) => {
    const listener = (_e, open) => cb(open);
    ipcRenderer.on("rooki:expand", listener);
    return () => ipcRenderer.removeListener("rooki:expand", listener);
  },
  onMode: (cb) => {
    const listener = (_e, mode) => cb(mode);
    ipcRenderer.on("rooki:mode", listener);
    return () => ipcRenderer.removeListener("rooki:mode", listener);
  },
});