/**
 * ROOKI Electron Main Process
 *
 * Manages:
 * - Splash/loading window (shows instantly)
 * - Application window (main UI, shown when ready)
 * - Local services (STT, Agent bridge)
 * - IPC between renderer and main process
 * - Single instance enforcement
 * - Clean shutdown
 */

const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, screen, session } = require("electron");
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const net = require("net");
const { getNativeLocationCached, getPrefetch } = require("./boot-prefetch.cjs");

// Brand name for window, tray and taskbar.
app.setName("ROOKI");

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------
const IS_DEV = process.env.ROOKI_DEV === "1";
let ROOT;
function getRoot() {
  if (ROOT) return ROOT;
  ROOT = IS_DEV
    ? path.resolve(__dirname, "..")
    : path.dirname(app.getAppPath());
  return ROOT;
}
const TOOLS_DIR = path.join(getRoot(), "tools");
/* portable Node installed by setup.cmd lives in tools/node - make it visible to child services */
const PORTABLE_NODE = path.join(TOOLS_DIR, "node");
if (fs.existsSync(path.join(PORTABLE_NODE, "node.exe"))) {
  process.env.PATH = PORTABLE_NODE + path.delimiter + (process.env.PATH || "");
}
const VENV_PY = path.join(TOOLS_DIR, "venv", "Scripts", "python.exe");
const STT_SERVER = path.join(getRoot(), "stt_server.py");
const TTS_SERVER = path.join(getRoot(), "tts_server.py");
const AGENT_SERVER = path.join(TOOLS_DIR, "agent", "server.mjs");
const VITE_JS = path.join(getRoot(), "node_modules", "vite", "bin", "vite.js");

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let splashWindow = null;
let mainWindow = null;
let tray = null;
let services = {};

// ---------------------------------------------------------------------------
// Single instance — enforced after app is ready
// ---------------------------------------------------------------------------
let gotLock = false;
function initSingleInstance() {
  gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  }
  app.on("second-instance", () => {
    if (mainWindow) {
      restoreMain();
    } else if (splashWindow) {
      splashWindow.focus();
    }
  });
}

// Run immediately (app may already be ready in some contexts)
if (app.isReady()) {
  initSingleInstance();
} else {
  app.whenReady().then(initSingleInstance);
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
// Let the renderer play audio (boot voice, speech) without a user gesture.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

/* Native OS location bridge. Chromium's own geolocation fails in Electron on
   Windows ("Failed to query location from network service"), so the renderer
   asks the main process for a WinRT Geolocator fix. Logs omit coordinates. */
ipcMain.handle("rooki:location:get", async () => {
  const res = await getNativeLocationCached();
  if (res.ok) {
    console.log(
      `[LOCATION] native fix source=${res.positionSource || "unknown"} accuracy=${Math.round(res.accuracy || 0)}m elapsed=${res.elapsedMs}ms`
    );
  } else {
    console.warn(
      `[LOCATION] native provider failed error=${res.error || "unknown"} permission=${res.permission || "unknown"} elapsed=${res.elapsedMs}ms`
    );
  }
  return res;
});

/* Location, address and weather fetched during loading.html so the welcome
   popup already has live values on its first paint. */
ipcMain.handle("rooki:boot-prefetch", async () => getPrefetch());

app.whenReady().then(() => {
  /* Allow geolocation (native bridge + browser fallback), media and the app's
     other real permissions; everything else stays denied. */
  try {
    const ses = session.defaultSession;
    const allowed = new Set([
      "geolocation",
      "geolocation-approximate",
      "media",
      "notifications",
      "fullscreen",
      "clipboard-read",
      "clipboard-sanitized-write",
    ]);
    ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)));
  } catch {
    /* permission wiring is best-effort */
  }
  if (IS_DEV) {
    // boot vite first so the very first load lands on the BootScreen
    startService("vite", "node", [VITE_JS, "--host", "0.0.0.0", "--port", "5173"]).catch(() => {});
  }
  /* start the location/weather prefetch while the loading screen is up */
  void getPrefetch();
  createMainWindow();
  createTray();

  /* background children — killed on quit */
  startService("agent", "node", [AGENT_SERVER]).catch(() => {});
  startService("stt", findPython(), findPythonArgs(STT_SERVER)).catch(() => {});
  startService("tts", findPython(), findPythonArgs(TTS_SERVER)).catch(() => {});

  app.on("activate", () => {
    if (!mainWindow) return;
    restoreMain();
  });
});// ---------------------------------------------------------------------------
// Main window — the actual ROOKI UI
// ---------------------------------------------------------------------------
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: "ROOKI",
    icon: path.join(getRoot(), "public", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      /* keep voice / queued-speech / scheduler timers alive while hidden */
      backgroundThrottling: false,
    },
    /* show instantly on shortcut click — boot/loading renders in this window,
       never hidden in the background */
    show: true,
    backgroundColor: "#040208",
  });

  mainWindow.on("close", () => {
    app.isQuitting = true;
    app.quit();
  });
  mainWindow.on("restore", () => {
    if (currentMode === "minimized") {
      currentMode = "full";
      stopCardWatch();
      if (floaterWin && !floaterWin.isDestroyed()) floaterWin.hide();
      updateAutoMinWatch();
    }
  });
  /* another app came over ROOKI while it is working on a task -> mini card */
  mainWindow.on("blur", () => {
    if (app.isQuitting || currentMode !== "full" || !isMainWorking()) return;
    setTimeout(checkAutoMinimize, 130);
  });
  /* native titlebar minimize also lands on the compact card with Maximize */
  mainWindow.on("minimize", () => {
    if (app.isQuitting || currentMode === "minimized") return;
    setTimeout(() => {
      if (app.isQuitting || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isMinimized()) return;
      if (currentMode !== "minimized") setMode("minimized");
    }, 40);
  });
  mainWindow.on("maximize", () => {
    if (currentMode !== "minimized") currentMode = "full";
  });

  /* self-heal when the renderer dies or the window stops pumping (GPU reset) */
  mainWindow.webContents.on("render-process-gone", (_e, details) => {
    console.error(`[DESKTOP] main renderer gone: ${details?.reason || "unknown"}`);
    recoverMainWindow("renderer gone");
  });
  let unresponsive = false;
  mainWindow.on("unresponsive", () => {
    unresponsive = true;
    console.error("[DESKTOP] main window unresponsive");
    setTimeout(() => {
      if (!unresponsive) return;
      if (currentMode === "minimized") return;
      recoverMainWindow("unresponsive");
    }, 2500);
  });
  mainWindow.on("responsive", () => {
    unresponsive = false;
  });

  // Local splash first — paints instantly, then navigates to the app itself
  // once Vite (dev) and the TinyASR model checks report real progress.
  mainWindow.loadFile(path.join(getRoot(), "public", "loading.html"), {
    query: { dev: IS_DEV ? "1" : "0" },
  });
}

// ---------------------------------------------------------------------------
// Service management
// ---------------------------------------------------------------------------
let lastMainRecover = 0;
function recoverMainWindow(reason) {
  if (app.isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  const now = Date.now();
  if (now - lastMainRecover < 30000) return;
  lastMainRecover = now;
  console.error(`[DESKTOP] recovering main window (${reason})`);
  try {
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    if (IS_DEV) mainWindow.loadURL("http://localhost:5173").catch(() => {});
    else mainWindow.loadFile(path.join(getRoot(), "dist", "index.html")).catch(() => {});
  } catch (err) {
    console.error("[DESKTOP] main window recovery failed:", err);
  }
}

function findPython() {
  if (fs.existsSync(VENV_PY)) return VENV_PY;
  return "py";
}

function findPythonArgs(script = STT_SERVER) {
  if (fs.existsSync(VENV_PY)) return [script];
  return ["-3.13", script];
}

function waitForPort(port, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tryConnect = () => {
      const sock = net.connect(port, "127.0.0.1");
      sock.once("connect", () => {
        sock.destroy();
        resolve(true);
      });
      sock.once("error", () => {
        sock.destroy();
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Port ${port} not ready after ${timeoutMs}ms`));
        } else {
          setTimeout(tryConnect, 500);
        }
      });
    };
    tryConnect();
  });
}

function startService(name, command, args, options = {}) {
  return new Promise((resolve, reject) => {
    console.log(`[DESKTOP] Starting ${name}: ${command} ${args.join(" ")}`);
    const proc = spawn(command, args, {
      cwd: getRoot(),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      ...options,
    });

    proc.stdout.on("data", (d) => {
      process.stdout.write(`[${name}] ${d}`);
    });
    proc.stderr.on("data", (d) => {
      process.stderr.write(`[${name}:err] ${d}`);
    });

    proc.on("error", (err) => {
      console.error(`[DESKTOP] ${name} failed to start:`, err);
      reject(err);
    });

    proc.on("exit", (code) => {
      console.log(`[DESKTOP] ${name} exited with code ${code}`);
      delete services[name];
    });

    services[name] = proc;
    resolve(proc);
  });
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------
function createTray() {
  const iconPath = path.join(getRoot(), "public", "tray-icon.png");
  let icon;
  try {
    icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) {
      icon = nativeImage.createEmpty();
    }
  } catch {
    icon = nativeImage.createEmpty();
  }

  tray = new Tray(icon);
  tray.setToolTip("ROOKI");

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Show ROOKI",
      click: () => restoreMain(),
    },
    {
      label: "Maximize / Restore",
      click: () => toggleMaximize(),
    },
    {
      label: "Minimize to card",
      click: () => setMode("minimized"),
    },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        app.isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on("click", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized() || !mainWindow.isVisible()) {
      restoreMain();
      return;
    }
    mainWindow.hide();
  });
}
// ---------------------------------------------------------------------------
// Minimized mini card — small always-on-top surface with maximize/restore.
// Same brain, extra presentation: status tags + live text. Position persists.
// ---------------------------------------------------------------------------
const FLOATER_SIZES = {
  minimized: { w: 360, h: 82 },
  expandedH: 360,
};
let floaterWin = null;
let floaterMode = "minimized";
let currentMode = "full";
let cardTopWatch = null;
let mainWorkState = "idle";
let autoMinWatch = null;
let cardHistory = [];

/* recent conversation shown in the minimized card (survives minimize/restore) */
function pushCardHistory(user, rooki) {
  const u = String(user || "").trim();
  const r = String(rooki || "").trim();
  if (u) {
    const last = cardHistory[cardHistory.length - 1];
    if (!last || last.role !== "user" || last.text !== u) cardHistory.push({ role: "user", text: u.slice(0, 400) });
  }
  if (r) {
    const last = cardHistory[cardHistory.length - 1];
    if (!last || last.role !== "ai" || last.text !== r) cardHistory.push({ role: "ai", text: r.slice(0, 600) });
  }
  if (cardHistory.length > 30) cardHistory = cardHistory.slice(-30);
  return cardHistory;
}

function isMainWorking() {
  return mainWorkState === "thinking" || mainWorkState === "researching" || mainWorkState === "speaking";
}

/* while ROOKI is busy, if another app takes focus/overlaps, drop into the
   always-on-top mini card so the task stays visible over everything */
function checkAutoMinimize() {
  if (app.isQuitting || currentMode !== "full" || !mainWindow || mainWindow.isDestroyed()) return;
  if (!isMainWorking() || !mainWindow.isVisible() || mainWindow.isMinimized()) return;
  if (!mainWindow.isFocused()) setMode("minimized");
}
function updateAutoMinWatch() {
  const need = !app.isQuitting && currentMode === "full" && isMainWorking() && mainWindow && !mainWindow.isDestroyed();
  if (need && !autoMinWatch) autoMinWatch = setInterval(checkAutoMinimize, 700);
  if (!need && autoMinWatch) {
    clearInterval(autoMinWatch);
    autoMinWatch = null;
  }
}

/* the minimized card must sit above every other window/tab/app layer while a
   task runs outside ROOKI — only touch the window when something actually
   needs fixing (unconditional setAlwaysOnTop/moveTop every tick churned the
   compositor and hung the app) */
function ensureCardOnTop(force = false) {
  if (currentMode !== "minimized" || !floaterWin || floaterWin.isDestroyed()) return;
  const wc = floaterWin.webContents;
  if (!wc || wc.isDestroyed()) return;
  try {
    if (!floaterWin.isVisible()) floaterWin.showInactive();
    if (!floaterWin.isAlwaysOnTop() || force) {
      floaterWin.setAlwaysOnTop(true, "screen-saver", 1);
      floaterWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      if (force) floaterWin.moveTop();
    }
  } catch (err) {
    console.error("[DESKTOP] card topmost check failed:", err);
  }
}
function startCardWatch() {
  stopCardWatch();
  cardTopWatch = setInterval(() => ensureCardOnTop(false), 1000);
}
function stopCardWatch() {
  if (cardTopWatch) clearInterval(cardTopWatch);
  cardTopWatch = null;
}

function floaterSettingsPath() {
  return path.join(app.getPath("userData"), "floater.json");
}
const FLOATER_SETTINGS_VERSION = 2;
function defaultFloaterSettings() {
  return { v: FLOATER_SETTINGS_VERSION, pos: null };
}
function loadFloaterSettings() {
  try {
    const s = { ...defaultFloaterSettings(), ...JSON.parse(fs.readFileSync(floaterSettingsPath(), "utf8")) };
    /* v1 files only had the old bottom-right default; start the strip top-center once */
    return s.v === FLOATER_SETTINGS_VERSION ? s : defaultFloaterSettings();
  } catch {
    return defaultFloaterSettings();
  }
}
function saveFloaterSettings(patch) {
  const s = { ...loadFloaterSettings(), ...patch, v: FLOATER_SETTINGS_VERSION };
  try {
    fs.writeFileSync(floaterSettingsPath(), JSON.stringify(s, null, 2));
  } catch {}
  return s;
}
function clampPos(pos, w, h) {
  if (!pos || typeof pos.x !== "number" || typeof pos.y !== "number") {
    const wa = screen.getPrimaryDisplay().workArea;
    return { x: wa.x + Math.round((wa.width - w) / 2), y: wa.y + 12 };
  }
  const d = screen.getDisplayNearestPoint({ x: Math.round(pos.x), y: Math.round(pos.y) });
  const wa = d.workArea;
  return {
    x: Math.min(Math.max(pos.x, wa.x), wa.x + wa.width - w),
    y: Math.min(Math.max(pos.y, wa.y), wa.y + wa.height - h),
  };
}

/* dropdown panel: animate the window height, keeping the strip's top-left fixed */
let floaterHeightTimer = null;
let floaterExpanded = false;
function setFloaterExpanded(open) {
  floaterExpanded = !!open;
  if (!floaterWin || floaterWin.isDestroyed()) return;
  const b = floaterWin.getBounds();
  const targetH = floaterExpanded ? FLOATER_SIZES.expandedH : FLOATER_SIZES.minimized.h;
  const pos = clampPos({ x: b.x, y: b.y }, b.width, targetH);
  clearInterval(floaterHeightTimer);
  const from = b.height;
  if (from === targetH) return;
  const start = Date.now();
  const dur = 180;
  floaterHeightTimer = setInterval(() => {
    if (!floaterWin || floaterWin.isDestroyed()) {
      clearInterval(floaterHeightTimer);
      return;
    }
    const t = Math.min(1, (Date.now() - start) / dur);
    const e = 1 - Math.pow(1 - t, 3);
    const h = Math.round(from + (targetH - from) * e);
    floaterWin.setBounds({ x: pos.x, y: pos.y, width: b.width, height: h });
    if (t >= 1) clearInterval(floaterHeightTimer);
  }, 16);
}

function createFloater() {
  floaterMode = "minimized";
  const dim = FLOATER_SIZES.minimized;
  if (floaterWin && !floaterWin.isDestroyed()) {
    clearInterval(floaterHeightTimer);
    floaterExpanded = false;
    const b = floaterWin.getBounds();
    const pos = clampPos({ x: b.x, y: b.y }, dim.w, dim.h);
    floaterWin.setBounds({ x: pos.x, y: pos.y, width: dim.w, height: dim.h });
    if (!floaterWin.webContents.isLoading()) {
      floaterWin.webContents.send("rooki:mode", floaterMode);
      floaterWin.webContents.send("rooki:expand", false);
    }
    return floaterWin;
  }
  const s = loadFloaterSettings();
  const pos = clampPos(s.pos, dim.w, dim.h);
  floaterWin = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: dim.w,
    height: dim.h,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: true,
    show: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "floater-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  floaterWin.setAlwaysOnTop(true, "screen-saver", 1);
  floaterWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  floaterWin.on("always-on-top-changed", (_e, isTop) => {
    /* deferred + state-checked so a stubborn platform can never recurse */
    if (isTop || currentMode !== "minimized") return;
    setTimeout(() => {
      if (!floaterWin || floaterWin.isDestroyed() || !floaterWin.isAlwaysOnTop()) {
        ensureCardOnTop();
      }
    }, 80);
  });
  floaterWin.on("blur", () => {
    if (currentMode === "minimized") setTimeout(() => ensureCardOnTop(true), 120);
  });
  floaterWin.loadFile(path.join(__dirname, "floater.html"));
  floaterWin.webContents.on("did-finish-load", () => {
    floaterWin.webContents.send("rooki:mode", floaterMode);
    floaterWin.webContents.send("rooki:history", cardHistory);
    floaterWin.webContents.send("rooki:expand", false);
  });
  /* persist position (debounced) */
  let posTimer = null;
  floaterWin.on("move", () => {
    clearTimeout(posTimer);
    posTimer = setTimeout(() => {
      if (!floaterWin || floaterWin.isDestroyed()) return;
      saveFloaterSettings({ pos: { x: floaterWin.getBounds().x, y: floaterWin.getBounds().y } });
    }, 400);
  });
  floaterWin.on("closed", recoverFloater);
  floaterWin.webContents.on("render-process-gone", recoverFloater);
  return floaterWin;
}

/* if the mini card dies while minimized, bring it right back — otherwise
   ROOKI silently haunts the background with no visible surface to recover */
function recoverFloater() {
  if (currentMode !== "minimized" || app.isQuitting) return;
  setTimeout(() => {
    if (currentMode !== "minimized" || app.isQuitting || !mainWindow) return;
    const w = createFloater();
    if (w && !w.isDestroyed()) {
      w.showInactive();
      ensureCardOnTop();
      startCardWatch();
    }
  }, 350);
}

function restoreMain() {
  if (!mainWindow) return;
  stopCardWatch();
  if (floaterWin && !floaterWin.isDestroyed()) floaterWin.hide();
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
  currentMode = "full";
  updateAutoMinWatch();
}

/* Windows drops maximize() issued in the same tick as restore()/show(), so
   keep applying until the window actually reached the requested state. */
function bringMain(shouldMaximize) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  stopCardWatch();
  if (floaterWin && !floaterWin.isDestroyed()) floaterWin.hide();
  currentMode = "full";
  updateAutoMinWatch();
  let tries = 0;
  const apply = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    if (shouldMaximize && !mainWindow.isMaximized()) mainWindow.maximize();
    if (shouldMaximize) mainWindow.focus();
    return !mainWindow.isMinimized() && (!shouldMaximize || mainWindow.isMaximized());
  };
  if (apply()) return;
  const iv = setInterval(() => {
    tries++;
    if (apply() || tries >= 30) {
      clearInterval(iv);
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    }
  }, 40);
  updateAutoMinWatch();
}

function maximizeMain() {
  bringMain(true);
}

/* keeps a maximized/restored window reachable after minimize */
function toggleMaximize() {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) {
    if (floaterWin && !floaterWin.isDestroyed()) floaterWin.hide();
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.unmaximize();
    mainWindow.focus();
    currentMode = "full";
  } else {
    bringMain(true);
  }
}

/* window-state machine: FULL / MINIMIZED (mini card with maximize) */
function setMode(mode) {
  if (!mainWindow) return;
  if (mode === "minimized") {
    currentMode = "minimized";
    updateAutoMinWatch();
    if (!mainWindow.isMinimized()) {
      if (!mainWindow.isVisible()) mainWindow.showInactive();
      mainWindow.minimize();
    }
    const w = createFloater();
    w.showInactive();
    ensureCardOnTop(true);
    startCardWatch();
    return;
  }
  /* full */
  restoreMain();
}

function floaterSend(channel, payload) {
  if (!floaterWin || floaterWin.isDestroyed()) return;
  const wc = floaterWin.webContents;
  if (!wc || wc.isDestroyed()) return;
  wc.send(channel, payload);
}

function openFloaterMenu() {
  const menu = Menu.buildFromTemplate([
    { label: "Open ROOKI", click: () => setMode("full") },
    { label: "Maximize ROOKI", click: () => { setMode("full"); if (mainWindow && !mainWindow.isMaximized()) mainWindow.maximize(); } },
    { type: "separator" },
    {
      label: "Minimize",
      click: () => setMode("minimized"),
    },
    {
      label: "Quit",
      click: () => {
        app.isQuitting = true;
        app.quit();
      },
    },
  ]);
  menu.popup({ window: floaterWin || mainWindow });
}

/* ---- IPC: renderer <-> main <-> mini card ---- */
ipcMain.handle("rooki:mode:get", () => floaterMode);
ipcMain.on("rooki:window:mode", (event, mode) => {
  if (mode === "minimized" || mode === "full") setMode(mode);
});
ipcMain.on("rooki:window:toggle-maximize", () => toggleMaximize());
ipcMain.on("rooki:window:maximize", () => maximizeMain());
ipcMain.on("rooki:conversation", (event, data) => {
  const text = String(data?.rooki || "").slice(0, 400);
  const user = String(data?.user || "").slice(0, 200);
  if (!text && !user) return;
  pushCardHistory(user, text);
  floaterSend("rooki:conv", { user, rooki: text, state: data?.state || "speaking", history: cardHistory });
});
ipcMain.on("rooki:notification", (event, data) => {
  const text = String(data?.text || "").slice(0, 300);
  if (text) {
    pushCardHistory("", text);
    floaterSend("rooki:history", cardHistory);
  }
  floaterSend("rooki:notify", { text });
});
ipcMain.on("rooki:state", (event, state) => {
  mainWorkState = String(state || "idle");
  floaterSend("rooki:state", state);
  updateAutoMinWatch();
});
ipcMain.on("rooki:audio", (event, level) => {
  /* only forward while the card is actually on screen */
  if (!floaterWin || floaterWin.isDestroyed() || !floaterWin.isVisible()) return;
  const n = Number(level);
  if (Number.isFinite(n)) floaterSend("rooki:audio", Math.max(0, Math.min(1, n)));
});
ipcMain.on("rooki:floating:restore", () => setMode("full"));
ipcMain.on("rooki:floating:maximize", () => maximizeMain());
ipcMain.on("rooki:floating:menu", () => openFloaterMenu());
ipcMain.on("rooki:floating:expand", (_e, open) => setFloaterExpanded(!!open));
ipcMain.on("rooki:floating:stop", () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("rooki:stop-task");
});

// ---------------------------------------------------------------------------
// IPC handlers - Web Speech API (no Kokoro)
// ---------------------------------------------------------------------------
ipcMain.handle("tts-speak", async () => ({ ok: true, via: "web-speech" }));
ipcMain.handle("tts-stop", async () => ({ ok: true }));
ipcMain.handle("tts-configure", async (event, { voice, speed }) => ({ ok: true, voice: voice || "system", speed: speed || 1 }));
ipcMain.handle("tts-diagnostics", async () => ({ ok: true, diagnostics: { tts: "web-speech-api", ready: true } }));
ipcMain.handle("tts-ping", async () => ({ ok: true }));

app.on("window-all-closed", () => {
  // Don't quit on Windows — keep in tray
});

process.on("uncaughtException", (err) => {
  console.error("[DESKTOP] uncaughtException:", err);
});
process.on("unhandledRejection", (err) => {
  console.error("[DESKTOP] unhandledRejection:", err);
});

app.on("before-quit", async () => {
  app.isQuitting = true;
  stopCardWatch();
  // Stop services
  for (const [name, proc] of Object.entries(services)) {
    console.log(`[DESKTOP] Stopping ${name}...`);
    try { proc.kill(); } catch {}
  }
});
