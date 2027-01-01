/* ROOKI boot sequence — cinematic HUD core.
   Logic untouched: same checks, same real weighted progress, same callbacks.
   This file's render is presentation-only around that machinery. */

import { useEffect, useRef, useState } from "react";
import { INTRO_GLYPH_SVG } from "./introGlyph";
import { loadSettings } from "./memory";

type CheckState = "pending" | "running" | "ok" | "error" | "degraded";
export interface Check {
  id: string;
  label: string;
  weight: number;
  state: CheckState;
}

/* Weights sum to exactly 100 — the displayed percentage is derived from the
   real check states, so it can never exceed 100. STT carries the real boot
   cost; UI and voice output settle almost instantly. */
const INITIAL_CHECKS: Check[] = [
  { id: "ui", label: "UI CORE", weight: 6, state: "pending" },
  { id: "stt", label: "STT · TINYASR", weight: 88, state: "pending" },
  { id: "tts", label: "VOICE OUT", weight: 6, state: "pending" },
];

/* TinyASR cold load can still take a few seconds on CPU; keep a generous
   ceiling so STT never fails its boot check while warming in background. */
const STT_TIMEOUT_MS = 180_000;
const STT_POLL_MS = 700;
/* hard ceiling: whatever else happens, this boot is over fast. The mic was
   removed from boot entirely (a silent default device still grants a stream,
   and the permission dialog can pend forever in Electron) — the runtime
   handles mic picking instead. STT is a background warmup: if it isn't ready
   when the ceiling hits, the boot degrades it (not fails it) and carries on —
   typed input works regardless, and the runtime keeps answering as the model
   loads. A "stuck" boot must be structurally impossible. */
const BOOT_WATCHDOG_MS = 15_000;
/* full glyph animation runs 2.85s — never cut it off or flash past the intro */
const MIN_BOOT_MS = 3800;
const LEAVE_HOLD_MS = 180;
const LEAVE_MS = 700;

function getGreeting(): { text: string; period: string } {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return { text: "Good morning", period: "MORNING" };
  if (h >= 12 && h < 17) return { text: "Good afternoon", period: "AFTERNOON" };
  if (h >= 17 && h < 21) return { text: "Good evening", period: "EVENING" };
  return { text: "Working late", period: "NIGHT" };
}

function timeString(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/* fraction of the STT weight earned at each real backend stage */
const STT_STAGE_FRACTION: Record<string, number> = {
  starting: 0,
  importing_nemo: 0.2,
  loading_weights: 0.35,
  warming_inference: 0.75,
  ready: 1,
  warmup_failed: 0,
  load_failed: 0,
};

/* single source of truth for boot progress: earned weight of settled checks +
   live stage fraction for STT while it is still loading. Never > 100. */
export function bootTarget(checks: Check[], sttStage: string): number {
  return Math.min(
    100,
    checks.reduce((sum, c) => {
      if (c.state === "ok" || c.state === "degraded") return sum + c.weight;
      if (c.id === "stt" && c.state === "running")
        return sum + c.weight * (STT_STAGE_FRACTION[sttStage] ?? 0);
      return sum;
    }, 0)
  );
}

async function probeSTT(): Promise<{ up: boolean; stage: string }> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1500);
    /* hit the STT server directly (CORS is open) — works in dev, preview,
       plain browser, and the packaged file:// build, unlike the /stt proxy */
    const r = await fetch("http://127.0.0.1:8765/health", { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) {
      try {
        const j = (await r.json()) as { stage?: string };
        return { up: true, stage: j.stage ?? "starting" };
      } catch {
        return { up: false, stage: "starting" };
      }
    }
    const j = (await r.json()) as { ready?: boolean; stage?: string };
    return { up: true, stage: j.stage ?? "starting" };
  } catch {
    return { up: false, stage: "starting" };
  }
}

/* Boot voice - plays the saved app TTS voice (Piper), never Web Speech.
   Waits briefly for the local TTS server while it warms. */
function playBootVoice(): () => void {
  let stopped = false;
  let audio: HTMLAudioElement | null = null;
  let url = "";
  const line = "Rooki's waking up. Hang tight.";
  void (async () => {
    const deadline = Date.now() + 2500;
    while (!stopped && Date.now() < deadline) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 800);
        const r = await fetch("http://127.0.0.1:8767/health", { signal: ctrl.signal });
        clearTimeout(t);
        if (r.ok) break;
      } catch {
        /* TTS server still warming */
      }
      await new Promise((res) => setTimeout(res, 250));
    }
    if (stopped) return;
    const saved = loadSettings().ttsVoice;
    const voice = saved && saved !== "system" ? saved : "en_US-hfc_female-medium";
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 9000);
      const r = await fetch("http://127.0.0.1:8767/v1/audio/speech", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: line, voice, speed: 0.97 }),
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (!r.ok || stopped) return;
      const blob = await r.blob();
      if (stopped) return;
      url = URL.createObjectURL(blob);
      audio = new Audio(url);
      audio.onended = () => {
        if (url) URL.revokeObjectURL(url);
        url = "";
        audio = null;
      };
      await audio.play();
    } catch {
      if (url) URL.revokeObjectURL(url);
      url = "";
    }
  })();
  return () => {
    stopped = true;
    if (audio) {
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch {
        /* audio not ready */
      }
      audio = null;
    }
    if (url) {
      URL.revokeObjectURL(url);
      url = "";
    }
  };
}

export default function BootScreen({ onComplete }: { onComplete: (checks: Check[]) => void }) {
  const [checks, setChecks] = useState<Check[]>(INITIAL_CHECKS);
  const [sttStage, setSttStage] = useState("starting");
  const [display, setDisplay] = useState(0);
  const [stage, setStage] = useState("initializing");
  const [leaving, setLeaving] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [minElapsed, setMinElapsed] = useState(false);
  const greet = useRef(getGreeting());
  const doneRef = useRef(false);
  const watchdogFired = useRef(false);
  const stopVoiceRef = useRef<(() => void) | null>(null);

  const patch = (id: string, state: CheckState) =>
    setChecks((prev) => prev.map((c) => (c.id === id ? { ...c, state } : c)));
  const bank = (id: string) =>
    setChecks((prev) => prev.map((x) => (x.id === id ? { ...x, state: "ok" } : x)));

  useEffect(() => {
    let alive = true;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    (async () => {
      setStage("ROOKI systems initializing");
      patch("ui", "running");
      await wait(120);
      if (!alive || watchdogFired.current) return;
      bank("ui");

      stopVoiceRef.current = playBootVoice();

      /* Web Speech API is always available in modern browsers — check now,
         not after the long STT wait */
      patch("tts", "running");
      const hasTTS = "speechSynthesis" in window;
      hasTTS ? bank("tts") : patch("tts", "degraded");

      patch("stt", "running");
      setStage("linking stt node");
      const t0 = Date.now();
      let sttReady = false;
      let last = "";
      for (;;) {
        if (!alive || doneRef.current || watchdogFired.current) return;
        const s = await probeSTT();
        if (!alive || doneRef.current || watchdogFired.current) return;
        setSttStage(s.stage);
        if (s.stage === "ready") {
          sttReady = true;
          break;
        }
        const secs = Math.round((Date.now() - t0) / 1000);
        const msg = s.up
          ? s.stage === "loading_weights"
            ? `loading weights · ${secs}s`
            : s.stage === "warming_inference"
              ? `inference warmup · ${secs}s`
              : s.stage.replace(/_/g, " ")
          : `linking stt node · ${secs}s`;
        if (msg !== last) {
          last = msg;
          setStage(msg);
        }
        if (Date.now() - t0 > STT_TIMEOUT_MS) break;
        /* poll gently — model warmup takes 1-2 min; hammering the proxy
           just spams ECONNREFUSED logs while it loads */
        await wait(s.up ? STT_POLL_MS : 3000);
      }
      if (!alive || doneRef.current || watchdogFired.current) return;
      if (sttReady) {
        setStage("transcribe engine online");
        bank("stt");
      } else {
        /* warming, not failed: keep it out of the "error" gate and let the
           runtime finish loading it in the background */
        setStage("stt warming · continues in background");
        patch("stt", "degraded");
      }
      setStage("all systems nominal");
    })();

    return () => {
      alive = false;
      stopVoiceRef.current?.();
    };
  }, []);

  /* absolute watchdog: no configuration of this screen may outlive the ceiling.
     It force-settles the remaining checks instead of hard-cutting, so the bar
     still reaches an honest 100% before the interface reveal. */
  useEffect(() => {
    const t = setTimeout(() => {
      if (doneRef.current) return;
      watchdogFired.current = true;
      setStage("stt warming · continues in background");
      setChecks((prev) =>
        prev.map((c) => (c.state === "ok" || c.state === "degraded" ? c : { ...c, state: "degraded" }))
      );
    }, BOOT_WATCHDOG_MS);
    return () => clearTimeout(t);
  }, []);

  const failed = checks.filter((c) => c.state === "error");
  const settled = checks.every((c) => c.state !== "running" && c.state !== "pending");

  const target = bootTarget(checks, sttStage);
  const targetRef = useRef(0);
  useEffect(() => {
    targetRef.current = target;
  }, [target]);

  useEffect(() => {
    const iv = setInterval(() => {
      setDisplay((p) => {
        const t = targetRef.current;
        if (p >= t) return t;
        return Math.min(t, p + Math.max(0.4, (t - p) * 0.18));
      });
    }, 40);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setMinElapsed(true), MIN_BOOT_MS);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!settled || !minElapsed || doneRef.current) return;
    /* a failed check must be seen, not auto-skipped: hold the boot and make
       the user consciously continue into the interface */
    if (failed.length > 0 && !confirmed) return;
    doneRef.current = true;
    const t1 = setTimeout(() => setLeaving(true), LEAVE_HOLD_MS);
    const t2 = setTimeout(() => onComplete(checks), LEAVE_HOLD_MS + LEAVE_MS);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [settled, minElapsed, confirmed, failed.length, onComplete]);

  const g = greet.current;
  const shown = leaving ? 100 : display;
  const pct = Math.round(shown);
  const shownStage = leaving
    ? "ready"
    : settled
      ? failed.length
        ? "degraded · review"
        : checks.some((c) => c.id === "stt" && c.state === "degraded")
          ? "voice warming · continuing in background"
          : "systems online"
      : stage;

  const stateLabel = (s: CheckState) =>
    s === "ok" ? "READY" : s === "running" ? "···" : s === "degraded" ? "WARMING" : s === "error" ? "FAILED" : "—";

  return (
    <div className={`boot-screen${leaving ? " leaving" : ""}`}>
      <div className="boot-aura a1" />
      <div className="boot-aura a2" />
      <div className="boot-frame">
        <header className="boot-head">
          <span className="boot-kicker">ROOKI</span>
          <span className="boot-greet">{g.text} · {timeString()}</span>
        </header>

        <div className="boot-hero">
          <div className="boot-glyph" dangerouslySetInnerHTML={{ __html: INTRO_GLYPH_SVG }} />
          <div className="boot-stage-row">
            <span className="boot-pct">{pct}<i>%</i></span>
            <em className="boot-stage">{shownStage}</em>
          </div>
          <div className="boot-track" aria-hidden>
            <div className="boot-fill" style={{ width: `${shown}%` }} />
          </div>
        </div>

        <footer className="boot-foot">
          <ul className="boot-checks">
            {checks.map((c) => (
              <li key={c.id} data-state={c.state}>
                <i className="boot-dot" />
                <b>{c.label}</b>
                <em>{stateLabel(c.state)}</em>
              </li>
            ))}
          </ul>
          {failed.length > 0 && !confirmed && (
            <>
              <p className="boot-note">degraded subsystems fall back safely — typed input always works</p>
              <button className="boot-continue" onClick={() => setConfirmed(true)}>
                CONTINUE TO INTERFACE
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
