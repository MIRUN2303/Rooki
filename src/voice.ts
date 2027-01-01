/* Shared audio state + mic analysis + speech synthesis envelope.
   A single module-level object is written by the mic/synth loops and
   read every frame by the canvas visualizers. No React re-renders. */

import type { ReplyLang } from "./engine";

export type VoiceState =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "researching"
  | "completed";

export interface AudioState {
  state: VoiceState;
  level: number; // raw target energy 0..1
  amplitude: number; // smoothed 0..1
  freq: Float32Array; // normalized frequency bins 0..1
  pitch: number; // weighted center of mass of spectrum 0..1
}

export const audio: AudioState = {
  state: "idle",
  level: 0,
  amplitude: 0,
  freq: new Float32Array(128).fill(0),
  pitch: 0.5,
};

export const STATE_COLORS: Record<
  VoiceState,
  { core: string; glow: string; accent: string }
> = {
  idle: { core: "#8b5cf6", glow: "#4c1d95", accent: "#a78bfa" },
  listening: { core: "#a78bfa", glow: "#6d28d9", accent: "#c4b5fd" },
  thinking: { core: "#c4b5fd", glow: "#7c3aed", accent: "#ffffff" },
  speaking: { core: "#c026d3", glow: "#9333ea", accent: "#f0abfc" },
  researching: { core: "#a78bfa", glow: "#7c3aed", accent: "#67e8f9" },
  completed: { core: "#ddd6fe", glow: "#8b5cf6", accent: "#c4b5fd" },
};

export function setState(s: VoiceState) {
  audio.state = s;
}

/* ---------------- mic ---------------- */

let ctx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let stream: MediaStream | null = null;
let micRunning = false;
let selectedInputDeviceId: string | null = null;
let recorder: MediaRecorder | null = null;
let chunks: Blob[] = [];

export type MicResult = { ok: boolean; reason?: "denied" | "nomic" | "busy" | "insecure" | "failed" };

/* Chromium routes the DEFAULT input to whatever Windows thinks is "in use" —
   often a Bluetooth hands-free endpoint that answers getUserMedia but captures
   pure digital silence. So we open each input for a beat, keep the first one
   with real signal, and reuse it for the rest of the session. */
let liveDeviceId: string | null = null;
const LIVE_CLEAR = 0.03; // normalized spectrum max that qualifies as "real" input
/* digital-silence floor: a dead endpoint (Bluetooth hands-free answering with
   nothing, muted array) reads ~0 bins; the faintest real noise reads higher */
const FLOOR_CLEAR = 0.02;
let pinnedInput: string | null = null;

function probeMaxAudio(deviceId: string, ms: number): Promise<number> {
  return new Promise((resolve) => {
    let finalize = false;
    let ctx: AudioContext | null = null;
    let probeStream: MediaStream | null = null;
    const finish = (v: number) => {
      if (finalize) return;
      finalize = true;
      window.clearTimeout(t);
      probeStream?.getTracks().forEach((tr) => tr.stop());
      ctx?.close().catch(() => {});
      resolve(v);
    };
    const t = window.setTimeout(() => finish(0), ms + 500);
    navigator.mediaDevices
      .getUserMedia({ audio: { deviceId: { exact: deviceId } } })
      .then((st) => {
        probeStream = st;
        ctx = new AudioContext();
        const an = ctx.createAnalyser();
        an.fftSize = 1024;
        an.smoothingTimeConstant = 0.3;
        ctx.createMediaStreamSource(st).connect(an);
        const buf = new Uint8Array(an.frequencyBinCount);
        const t0 = performance.now();
        const tick = () => {
          if (finalize) return;
          an.getByteFrequencyData(buf);
          let mx = 0;
          for (let i = 0; i < buf.length; i++) if (buf[i] > mx) mx = buf[i];
          if (mx / 255 >= LIVE_CLEAR) return finish(mx / 255);
          if (performance.now() - t0 < ms) requestAnimationFrame(tick);
          else finish(mx / 255);
        };
        tick();
      })
      .catch(() => finish(0));
  });
}

async function pickLiveDevice(exclude?: string): Promise<string | null> {
  const devices = (await enumerateAudioInputDevices()).slice(0, 6);
  const prefer = devices
    .filter((d) => !/hands-?free|telephony/i.test(d.label))
    .filter((d) => d.deviceId !== exclude);
  const rest = devices.filter((d) => prefer.indexOf(d) < 0 && d.deviceId !== exclude);
  const ordered = [...prefer, ...rest];
  /* if every other input is excluded/invalid, retry the excluded one — a
     "nowhere better exists" answer beats coming back empty-handed */
  if (exclude && !ordered.length) ordered.push(devices.find((d) => d.deviceId === exclude)!);
  let bestId: string | null = null;
  let bestMax = 0;
  for (const d of ordered) {
    if (!d) continue;
    const mx = await probeMaxAudio(d.deviceId, 1300);
    if (mx >= LIVE_CLEAR) return d.deviceId;
    if (mx >= FLOOR_CLEAR && mx > bestMax) {
      bestMax = mx;
      bestId = d.deviceId;
    }
  }
  return bestId;
}

export async function startMic(deviceId?: string | null): Promise<MicResult> {
  /* a device handed in (settings/UI) is a user choice — honored, not probed */
  if (deviceId) {
    pinnedInput = deviceId;
    return startMicFor(deviceId);
  }
  pinnedInput = null;
  if (liveDeviceId) return startMicFor(liveDeviceId);
  const chosen = await pickLiveDevice();
  if (chosen) {
    liveDeviceId = chosen;
    selectedInputDeviceId = chosen;
    return startMicFor(chosen);
  }
  return startMicFor(null);
}

/* true if the current input was auto-picked (not pinned by the user) and we
   hold a *different* live device we can fail over to */
export function canRetargetMic(): boolean {
  return !pinnedInput && liveDeviceId !== null;
}

/* the dead-default net: if the auto-picked device turns out to be silent,
   close it and reopen the next best live one. Returns the new device id, or
   null if there's nowhere better to go (keep the current input). */
export async function retargetMic(): Promise<string | null> {
  if (pinnedInput) return null;
  const previous = liveDeviceId;
  stopMic();
  const chosen = await pickLiveDevice(previous ?? undefined);
  if (!chosen || chosen === previous) {
    if (previous) {
      liveDeviceId = previous;
      await startMicFor(previous);
    }
    return null;
  }
  liveDeviceId = chosen;
  selectedInputDeviceId = chosen;
  const r = await startMicFor(chosen);
  if (!r.ok) return null;
  return chosen;
}

export function getLiveDeviceId(): string | null {
  return liveDeviceId;
}

export async function startMicFor(deviceId: string | null): Promise<MicResult> {
  try {
    const constraints: MediaStreamConstraints = {
      audio: deviceId ? { deviceId: { exact: deviceId } } : true
    };
    stream = await navigator.mediaDevices.getUserMedia(constraints);
    ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.7;
    src.connect(analyser);
    micRunning = true;
    if (deviceId) selectedInputDeviceId = deviceId;
    micLoop();
    return { ok: true };
  } catch (e) {
    const name = e instanceof DOMException ? e.name : "";
    if (name === "NotAllowedError") return { ok: false, reason: "denied" };
    if (name === "NotFoundError") return { ok: false, reason: "nomic" };
    if (name === "NotReadableError" || name === "AbortError") return { ok: false, reason: "busy" };
    return { ok: false, reason: window.isSecureContext ? "failed" : "insecure" };
  }
}

export function setInputDeviceId(deviceId: string | null) {
  selectedInputDeviceId = deviceId;
}

export function getInputDeviceId(): string | null {
  return selectedInputDeviceId;
}

export async function enumerateAudioInputDevices(): Promise<MediaDeviceInfo[]> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "audioinput");
  } catch {
    return [];
  }
}

export async function enumerateAudioOutputDevices(): Promise<MediaDeviceInfo[]> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "audiooutput");
  } catch {
    return [];
  }
}

export function isOutputDeviceSupported(): boolean {
  if (typeof HTMLAudioElement === "undefined") return false;
  const audio = document.createElement("audio");
  return "setSinkId" in audio;
}

export function isOutputDeviceSelectionSupported(): boolean {
  if (typeof HTMLAudioElement === "undefined") return false;
  const audio = document.createElement("audio");
  return "setSinkId" in audio;
}

export function stopMic() {
  micRunning = false;
  analyser = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  ctx?.close();
  ctx = null;
  audio.level = 0;
  audio.amplitude = 0;
  const r = recorder;
  recorder = null;
  if (r && r.state !== "inactive") {
    r.ondataavailable = null;
    r.onstop = null;
    try {
      r.stop();
    } catch {
      /* noop */
    }
  }
  chunks = [];
}

export function stopListening() {
  stopMic();
  selectedInputDeviceId = null;
}

/* real capture state — the UI must not claim "listening" when the mic or recorder is dead */
export function isMicLive(): boolean {
  return micRunning && !!stream && stream.getAudioTracks().some((t) => t.readyState === "live");
}

export function isRecording(): boolean {
  return !!recorder && recorder.state === "recording";
}

export function startRecord() {
  if (!stream || recorder) return;
  chunks = [];
  let r: MediaRecorder;
  try {
    r = new MediaRecorder(stream);
  } catch {
    return;
  }
  recorder = r;
  r.ondataavailable = (e) => {
    if (recorder === r && e.data.size) chunks.push(e.data);
  };
  r.start(250);
}

/* A MediaRecorder only writes the WebM header into its first chunk; clearing
   chunks on the same recorder left the next STT blob headerless and empty.
   Restart the recorder so every utterance starts with a valid stream. */
export function resetRecord() {
  const r = recorder;
  recorder = null;
  chunks = [];
  if (r && r.state !== "inactive") {
    r.ondataavailable = null;
    r.onstop = null;
    try {
      r.stop();
    } catch {
      /* noop */
    }
  }
  if (stream) startRecord();
}

export function stopRecord(): Promise<Blob | null> {
  return new Promise((resolve) => {
    const r = recorder;
    const buf = chunks;
    recorder = null;
    chunks = [];
    if (!r || r.state === "inactive") {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(buf.length ? new Blob(buf, { type: r.mimeType || "audio/webm" }) : null);
    };
    r.ondataavailable = (e) => {
      if (e.data.size) buf.push(e.data);
    };
    r.onstop = finish;
    try {
      r.stop();
    } catch {
      finish();
    }
  });
}

function micLoop() {
  if (!micRunning || !analyser) return;
  try {
    const data = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(data);
    const n = audio.freq.length;
    let sum = 0;
    let pw = 0;
    let total = 0;
    for (let i = 0; i < n; i++) {
      const idx = Math.min(data.length - 1, Math.floor((i / n) * data.length));
      const v = data[idx] / 255;
      audio.freq[i] = v;
      sum += v;
      pw += v * i;
      total += v;
    }
    /* ponytail: +2dB fixed input boost (10^(2/20) ≈ 1.259) applied post-FFT —
       quieter voices meter/trigger higher without touching the device gain.
       Clamp keeps the level inside 0..1 for the meter and speech gate. */
    audio.level = Math.min(1, (sum / n) * 1.259);
    audio.pitch = total > 0 ? pw / total / n : 0.5;
    /* smooth amplitude so the strands/meter breathe with the mic */
    audio.amplitude += (audio.level - audio.amplitude) * 0.18;
  } catch {
    /* the audio graph died (context closed/suspended) — rebuild the mic */
    micRunning = false;
    stopMic();
    startMic().catch(() => {});
    return;
  }
  requestAnimationFrame(micLoop);
}

/* ---------------- output device support (media only) ---------------- */

let mediaAudioElement: HTMLAudioElement | null = null;

function getMediaAudioElement(): HTMLAudioElement {
  if (!mediaAudioElement) {
    mediaAudioElement = document.createElement("audio");
    mediaAudioElement.preload = "auto";
  }
  return mediaAudioElement;
}

export function setOutputDeviceId(deviceId: string | null) {
  if (deviceId && isOutputDeviceSupported()) {
    const audioEl = getMediaAudioElement();
    audioEl.setSinkId(deviceId).catch((e) => {
      console.warn("Failed to set output device:", e);
    });
  }
}

/* ---------------- TTS configuration ---------------- */

const PIPER_URL = "http://127.0.0.1:8767";
const PIPER_VOICE = "en_US-hfc_female-medium";
const SYSTEM_VOICE = "system";

let ttsVoice = PIPER_VOICE;

export function setTtsVoice(voice: string) {
  ttsVoice = voice.trim() || PIPER_VOICE;
}

export function setTtsSpeed(_speed: number) {
  // Speed is passed per utterance; kept for compatibility
}

function piperEligible(lang: ReplyLang, text: string): boolean {
  return (
    ttsVoice !== SYSTEM_VOICE &&
    lang === "en" &&
    !/[\u0B80-\u0BFF\u4e00-\u9fa5]/.test(text) &&
    typeof window !== "undefined" &&
    !!(window as unknown as { location?: unknown }).location &&
    typeof Audio !== "undefined" &&
    typeof fetch === "function" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  );
}

export function getTtsStatus(): { ready: boolean; voice: string; speed: number; device: string } {
  const hasPiper = typeof window !== "undefined" && !!(window as unknown as { location?: unknown }).location;
  const hasTTS = typeof window !== "undefined" && "speechSynthesis" in window;
  const usePiper = hasPiper && ttsVoice !== SYSTEM_VOICE;
  return {
    ready: usePiper || hasTTS,
    voice: usePiper ? ttsVoice : "system",
    speed: 1.0,
    device: usePiper ? "piper-onnx" : "web-speech-api",
  };
}

/* ---------------- speech synthesis (Piper + Web Speech fallback) ---------------- */

let envRaf = 0;
let currentUtterance: SpeechSynthesisUtterance | null = null;
const liveUtterances = new Set<SpeechSynthesisUtterance>();
let speakWatchdog = 0;
let quietUntilAt = 0;
let speakSeq = 0;
let piperActive = false;
let piperAudio: HTMLAudioElement | null = null;
let piperAbort: AbortController | null = null;
let piperObjectUrl: string | null = null;
const piperQueue: { text: string; lang: ReplyLang; onEnd?: () => void }[] = [];

function clearSpeakWatchdog() {
  if (speakWatchdog) window.clearTimeout(speakWatchdog);
  speakWatchdog = 0;
}

function getPiperAudio(): HTMLAudioElement {
  if (!piperAudio) piperAudio = new Audio();
  return piperAudio;
}

function pickVoice(lang: ReplyLang) {
  const voices = window.speechSynthesis.getVoices();
  const prefix = lang === "zh" ? "zh" : lang === "ta" ? "ta" : "en";
  return voices.find((vv) => vv.lang.startsWith(prefix));
}

function startEnvelope(text: string, isLive: () => boolean) {
  cancelAnimationFrame(envRaf);
  const dur = Math.max(1400, text.length * 55);
  const t0 = performance.now();
  const tick = () => {
    if (!isLive()) return;
    const t = (performance.now() - t0) / dur;
    if (t >= 1) {
      audio.level = 0;
      audio.amplitude = 0;
      return;
    }
    const e = Math.sin(Math.PI * Math.min(1, t * 1.12)) ** 1.3;
    audio.amplitude = e * 0.9 + audio.amplitude * 0.1;
    audio.pitch = 0.42 + 0.22 * Math.sin(t * 29);
    for (let i = 0; i < audio.freq.length; i++) {
      const band = Math.max(0, Math.sin(t * (7 + i * 0.16) + i * 0.7) + Math.sin(t * 23 + i * 0.4) * 0.5);
      audio.freq[i] = band * e * 0.7 * (1 - (i / audio.freq.length) * 0.55);
    }
    envRaf = requestAnimationFrame(tick);
  };
  tick();
}

/* The main reply voice. onEnd fires once, only if this utterance is still the
   live one (cancel/replace never triggers a stale completion). */
export function speak(
  text: string,
  lang: ReplyLang,
  style?: { rate: number; pitch: number },
  onEnd?: () => void
): boolean {
  stopSpeaking();
  if (!text) return false;
  if (piperEligible(lang, text)) {
    startPiperSpeak(text, lang, style?.rate ?? 1.02, ++speakSeq, onEnd, false);
    return true;
  }
  return webSpeak(text, lang, style, onEnd);
}

/* Web Speech API voice (also the fallback for zh/ta or when Piper is offline). */
function webSpeak(
  text: string,
  lang: ReplyLang,
  style?: { rate: number; pitch: number },
  onEnd?: () => void
): boolean {
  if (!("speechSynthesis" in window) || !text) return false;

  window.speechSynthesis.resume(); /* un-wedge the engine if it silently stopped */

  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice(lang);
  if (v) u.voice = v;
  u.rate = style?.rate ?? 1.02;
  u.pitch = style?.pitch ?? 1;

  currentUtterance = u;
  liveUtterances.add(u);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    if (!liveUtterances.delete(u)) return; /* cancelled/replaced */
    if (currentUtterance === u) {
      currentUtterance = null;
      clearSpeakWatchdog();
      stopEnvelope();
      setState("completed");
    }
    /* short tail guard so room echo/speaker reverb is never picked up as speech */
    quietUntilAt = Math.max(quietUntilAt, Date.now() + 250);
    onEnd?.();
    drainPiperQueue();
  };

  u.onstart = () => {
    if (!liveUtterances.has(u)) return;
    setState("speaking");
    /* real speech duration comes from onend/isSpeaking — a length guess here
       kept the mic muted for seconds after ROOKI had already stopped talking */
    quietUntilAt = Date.now() + 100;
  };
  u.onend = finish;
  u.onerror = finish;

  clearSpeakWatchdog();
  /* Electron can drop onend; the watchdog keeps the turn from hanging. */
  speakWatchdog = window.setTimeout(finish, Math.max(6000, 3000 + text.length * 140));
  window.speechSynthesis.speak(u);
  startEnvelope(text, () => currentUtterance === u);
  return true;
}

function finishPiper(seq: number, onEnd?: () => void) {
  if (seq !== speakSeq || !piperActive) return;
  piperActive = false;
  piperAbort = null;
  clearSpeakWatchdog();
  cancelAnimationFrame(envRaf);
  audio.level = 0;
  audio.amplitude = 0;
  setState("completed");
  quietUntilAt = Math.max(quietUntilAt, Date.now() + 250);
  onEnd?.();
  drainPiperQueue();
}

async function startPiperSpeak(
  text: string,
  lang: ReplyLang,
  rate: number,
  seq: number,
  onEnd?: () => void,
  queued = false
) {
  piperActive = true;
  setState("speaking");
  quietUntilAt = Math.max(quietUntilAt, Date.now() + 100);
  const ctrl = new AbortController();
  piperAbort = ctrl;
  const fetchTimer = window.setTimeout(() => ctrl.abort(), 9000);
  startEnvelope(text, () => piperActive && seq === speakSeq);
  try {
    const res = await fetch(`${PIPER_URL}/v1/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: text, voice: ttsVoice, speed: rate }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`tts ${res.status}`);
    const blob = await res.blob();
    if (seq !== speakSeq || !piperActive) return;
    window.clearTimeout(fetchTimer);
    const url = URL.createObjectURL(blob);
    piperObjectUrl = url;
    const el = getPiperAudio();
    el.onended = () => finishPiper(seq, onEnd);
    el.onerror = () => finishPiper(seq, onEnd);
    el.src = url;
    clearSpeakWatchdog();
    speakWatchdog = window.setTimeout(() => finishPiper(seq, onEnd), Math.max(9000, 5000 + text.length * 140));
    await el.play();
  } catch {
    window.clearTimeout(fetchTimer);
    if (seq !== speakSeq) return;
    piperActive = false;
    piperAbort = null;
    cancelAnimationFrame(envRaf);
    if (!("speechSynthesis" in window)) {
      finishPiper(seq, onEnd);
    } else if (queued) {
      speakQueuedWeb(text, lang, onEnd);
    } else {
      webSpeak(text, lang, undefined, onEnd);
    }
  }
}

function drainPiperQueue() {
  if (piperActive || liveUtterances.size > 0 || !piperQueue.length) return;
  const next = piperQueue.shift()!;
  if (!piperEligible(next.lang, next.text)) {
    speakQueuedWeb(next.text, next.lang, next.onEnd);
    return;
  }
  startPiperSpeak(next.text, next.lang, 1.02, ++speakSeq, next.onEnd, true);
}

function stopEnvelope() {
  cancelAnimationFrame(envRaf);
  audio.level = 0;
  audio.amplitude = 0;
}

export function stopSpeaking() {
  speakSeq++;
  clearSpeakWatchdog();
  liveUtterances.clear();
  currentUtterance = null;
  piperActive = false;
  piperAbort?.abort();
  piperAbort = null;
  piperQueue.length = 0;
  if (piperAudio) {
    piperAudio.onended = null;
    piperAudio.onerror = null;
    try {
      piperAudio.pause();
      piperAudio.currentTime = 0;
    } catch {
      /* audio element not ready */
    }
  }
  if (piperObjectUrl) {
    URL.revokeObjectURL(piperObjectUrl);
    piperObjectUrl = null;
  }
  stopEnvelope();
  quietUntilAt = Math.max(quietUntilAt, Date.now() + 120);
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

/** while true, the mic layer must NOT auto-transcribe (ROOKI's own queued
    speech or system sounds are audible); the app checks this before firing
    an utterance. */
export function isTranscriptionQuiet() {
  return Date.now() < quietUntilAt;
}

export function quietRemaining(): number {
  return Math.max(0, quietUntilAt - Date.now());
}

/* Alarm tone for reminders: three two-tone bursts. Keeps the mic quiet so the
   beeps aren't transcribed as user speech. */
export function playAlarm() {
  try {
    const ac = new AudioContext();
    const t0 = ac.currentTime + 0.02;
    const pattern = [880, 1175, 880, 1175, 880, 1175];
    pattern.forEach((freq, i) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "square";
      osc.frequency.value = freq;
      const start = t0 + i * 0.22;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
      osc.connect(gain).connect(ac.destination);
      osc.start(start);
      osc.stop(start + 0.2);
    });
    window.setTimeout(() => ac.close().catch(() => {}), 1800);
    quietUntilAt = Math.max(quietUntilAt, Date.now() + 1500);
  } catch {
    /* audio unavailable */
  }
}

/* Speak but DON'T cancel what's already playing - joins the queue.
   Used for reminders/notifications: they never cut off a reply in progress,
   and any later speak()/stopSpeaking() (e.g. a fresh response) drops them. */
export function speakQueued(text: string, lang: ReplyLang, onEnd?: () => void) {
  if (!text) {
    onEnd?.();
    return;
  }
  if (piperEligible(lang, text)) {
    if (piperActive || liveUtterances.size > 0 || piperQueue.length > 0) {
      piperQueue.push({ text, lang, onEnd });
      quietUntilAt = Math.max(quietUntilAt, Date.now() + 600 + text.length * 75);
      return;
    }
    startPiperSpeak(text, lang, 1.02, ++speakSeq, onEnd, true);
    return;
  }
  speakQueuedWeb(text, lang, onEnd);
}

function speakQueuedWeb(text: string, lang: ReplyLang, onEnd?: () => void) {
  if (!("speechSynthesis" in window) || !text) {
    onEnd?.();
    return;
  }
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice(lang);
  if (v) u.voice = v;
  u.rate = 1.02;
  u.pitch = 1;
  liveUtterances.add(u);
  quietUntilAt = Math.max(quietUntilAt, Date.now() + 600 + text.length * (lang === "zh" ? 110 : 75));
  let done = false;
  let wd = 0;
  const armWatchdog = (ms: number) => {
    if (wd) window.clearTimeout(wd);
    wd = window.setTimeout(finish, ms);
  };
  const finish = () => {
    if (done) return;
    done = true;
    if (wd) window.clearTimeout(wd);
    if (!liveUtterances.delete(u)) return;
    quietUntilAt = Math.max(quietUntilAt, Date.now() + 350);
    if (!liveUtterances.size && audio.state === "speaking") setState("completed");
    onEnd?.();
    drainPiperQueue();
  };
  u.onstart = () => {
    if (!liveUtterances.has(u)) return;
    quietUntilAt = Math.max(quietUntilAt, Date.now() + 500 + text.length * (lang === "zh" ? 110 : 75));
    /* the queue wait is over: watchdog now measures this utterance itself */
    armWatchdog(Math.max(5000, 2500 + text.length * 140));
  };
  u.onend = finish;
  u.onerror = finish;
  /* covers a queued item that never gets a start event */
  armWatchdog(Math.max(18000, 9000 + text.length * 140));
  window.speechSynthesis.resume();
  window.speechSynthesis.speak(u);
}

/** A short user interrupt ("stop") still works; a normal sentence matching
    what ROOKI is saying is speaker echo, not a user turn. */
export function looksLikeSpokenEcho(heard: string, spoken: string): boolean {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  const hw = words(heard);
  if (hw.length < 2 || !spoken) return false;
  const sw = new Set(words(spoken));
  if (!sw.size) return false;
  return hw.filter((w) => sw.has(w)).length / hw.length >= 0.6;
}

export function isSpeaking() {
  return liveUtterances.size > 0 || piperActive;
}
