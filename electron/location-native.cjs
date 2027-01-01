/* Native OS location provider for the Electron main process.
 * Electron's Chromium geolocation network service fails on Windows (no Google
 * location backend), while the WinRT Geolocator works through Windows
 * location services (Wi-Fi / cellular / GPS). Spawned per request; no
 * coordinates are logged here. */

const { spawn } = require("child_process");
const path = require("path");

const SCRIPT = path.join(__dirname, "location-provider.ps1");
const POWERSHELL = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  : "powershell.exe";
const TIMEOUT_MS = 18000;

function getNativeLocation() {
  if (process.platform !== "win32") {
    return Promise.resolve({
      ok: false,
      error: "unsupported_platform",
      message: "Native location provider is only available on Windows.",
    });
  }
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer = null;

    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        child.kill();
      } catch {
        /* already exited */
      }
      resolve({ ...res, elapsedMs: Date.now() - started });
    };

    let child;
    try {
      child = spawn(
        POWERSHELL,
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT],
        { windowsHide: true }
      );
    } catch (e) {
      resolve({
        ok: false,
        error: "spawn_failed",
        message: String((e && e.message) || e),
        elapsedMs: Date.now() - started,
      });
      return;
    }

    timer = setTimeout(
      () => finish({ ok: false, error: "timeout", message: "Location request timed out." }),
      TIMEOUT_MS
    );

    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", (e) =>
      finish({ ok: false, error: "spawn_failed", message: String((e && e.message) || e) })
    );
    child.on("close", () => {
      if (settled) return;
      const line = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .pop();
      try {
        const parsed = JSON.parse(line || "");
        if (!parsed || typeof parsed !== "object") throw new Error("empty result");
        finish(parsed);
      } catch {
        finish({
          ok: false,
          error: "bad_output",
          message: (stderr || stdout || "native provider returned no JSON").trim().slice(0, 300),
        });
      }
    });
  });
}

module.exports = { getNativeLocation };
