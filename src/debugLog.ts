/* Live debug event stream: shown in the Debug panel, mirrored to the local
   agent bridge (GET http://127.0.0.1:8766/debug) and exposed on window.__rookiDebug
   so tests/opencode can watch every screen read, decision, tool call and reply. */

export interface DebugEvent {
  ts: number;
  cat: string;
  msg: string;
  detail?: string;
}

const KEY = "rooki.debuglog.v1";
const MAX = 400;
const listeners = new Set<() => void>();

function loadEvents(): DebugEvent[] {
  try {
    const raw = localStorage.getItem(KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? (arr as DebugEvent[]).slice(-MAX) : [];
  } catch {
    return [];
  }
}
let events: DebugEvent[] = loadEvents();
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(events.slice(-MAX)));
  } catch {
    /* storage full/unavailable - live log still works in memory */
  }
}

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

export function logDebug(cat: string, msg: string, detail?: unknown): void {
  let d: string | undefined;
  try {
    d =
      detail === undefined || detail === null || detail === ""
        ? undefined
        : clip(typeof detail === "string" ? detail : JSON.stringify(detail) || "", 1500);
  } catch {
    d = undefined;
  }
  const ev: DebugEvent = { ts: Date.now(), cat, msg: clip(String(msg), 500), ...(d ? { detail: d } : {}) };
  const prev = events[events.length - 1];
  if (prev && prev.cat === ev.cat && prev.msg === ev.msg && prev.detail === ev.detail && ev.ts - prev.ts < 800) return;
  events = [...events.slice(-(MAX - 1)), ev];
  for (const fn of listeners) fn();
  if (typeof location !== "undefined") {
    try {
      void fetch("http://127.0.0.1:8766/debug", {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: JSON.stringify(ev),
        keepalive: true,
      }).catch(() => {});
    } catch {
      /* agent bridge offline - localStorage still keeps the log */
    }
  }
  if (saveTimer === undefined) {
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      persist();
    }, 250);
  }
}

export function getDebugEvents(): DebugEvent[] {
  return events;
}

export function clearDebugEvents(): void {
  events = [];
  persist();
  for (const fn of listeners) fn();
}

export function subscribeDebug(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function debugEventsText(limit = 80): string {
  return events
    .slice(-limit)
    .map((e) => `${new Date(e.ts).toLocaleTimeString("en-US", { hour12: false })} [${e.cat}] ${e.msg}${e.detail ? ` — ${e.detail}` : ""}`)
    .join("\n");
}

if (typeof window !== "undefined" && typeof location !== "undefined") {
  (window as unknown as { __rookiDebug?: unknown }).__rookiDebug = {
    log: logDebug,
    events: () => events,
    text: (limit?: number) => debugEventsText(limit),
    clear: clearDebugEvents,
  };
}
