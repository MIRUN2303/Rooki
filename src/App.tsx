import { useEffect, useRef, useState } from "react";
import Background from "./Background";
import VoiceCore from "./VoiceCore";
import { ResearchPanel, DataPanel, ImagePanel, type LogEntry, type ResearchView, type DiagramView } from "./Panels";
import { ChatPanel } from "./Chat";
import {
  audio,
  setState,
  startMic,
  stopMic,
  startRecord,
  stopRecord,
  resetRecord,
  speak,
  speakQueued,
  playAlarm,
  stopSpeaking,
  isSpeaking,
  isTranscriptionQuiet,
  quietRemaining,
  isMicLive,
  isRecording,
  looksLikeSpokenEcho,
  STATE_COLORS,
  type VoiceState,
  getInputDeviceId,
  stopListening,
  canRetargetMic,
  retargetMic,
  setTtsVoice,
} from "./voice";
import { transcribe } from "./stt";
import { correctSpelling } from "./typo";
import {
  detectIntent,
  researchFollowUp,
  chatReply,
  needsResearchReply,
  whoAmIReply,
  rememberedReply,
  recallReply,
  openReply,
  rememberPayload,
  openPayload,
  mapPayload,
  isSelfLocateRequest,
  parseLocatePhrase,
  parseRoutePhrase,
  parseRouteRequest,
  parseQueuePhrase,
  parseChangeSongPhrase,
  parsePlayMediaPhrase,
  bi,
  detectLang,
  langName,
  type Bi,
  type ChartData,
  type Lang,
  type ReplyLang,
  type ResearchResult,
  type Names,
} from "./engine";
import {
  loadSettings,
  saveSettings,
  detectIdentityUpdate,
  saveNickname,
  storeSmartMemory,
  clearMemories,
  memoryRecall,
  rememberLanguage,
  saveSessionSummary,
  retrieveContext,
  compactMemory,
  llmChatResult,
  LLM_TRACE,
  rememberContent,
  lastResearchResult,
  anyProviderConfigured,
  updateWorkingMemory,
  findOrCreateThread,
  buildCrossDayContext,
  formatCrossDayContext,
  applyMemoryDecay,
  memoryManagerDebug,
  captureFeedback,
  type LlmError,
  type Settings,
  type WorkingMemory,
  type SessionThread,
} from "./memory";
import { researchTopic, searchImages, type ImageRef, type ResearchMode } from "./research";
import { stopInteraction } from "./interaction";
import {
  emotionStyle,
  refAction,
  runTurn,
  speechClean,
  type TurnTrace,
} from "./pipeline";
import { logDebug } from "./debugLog";
import { characterPrompt, getSituation, noteCharacterTurn, setSituation } from "./persona";
import DebugPanel from "./DebugPanel";
import SettingsModal from "./SettingsModal";
import VocalMeter from "./VocalMeter";
import type { Message } from "./Chat";
import type { MicResult } from "./voice";
import { callAgent } from "./agent";
import {
  youtubeMusicSearch,
  youtubeVideoSearch,
  toolByName,
  executeTool,
  type MediaItem,
  type ToolResult,
  type ToolDef,
  type ToolDeps,
} from "./tools";
import BootScreen from "./BootScreen";
import BootGreetingPopup, { type BootGreetingPopupData } from "./BootGreetingPopup";
import SchedulerPanel, { SchedulerToasts } from "./SchedulerPanel";
import { startScheduler, listTasks, getTask, onNotification, followTaskTick } from "./scheduler";
import type { FollowWatch } from "./scheduler";
import DailyBriefing, {
  getTimeGreeting,
  isFirstLoginToday,
  markBriefingShown,
  type BriefingData,
  type WeatherData,
  type ScheduleSummary,
  type SystemStatusItem,
} from "./DailyBriefing";
import {
  buildBootAiPrompt,
  buildBootAnnouncement,
  ensureBootStates,
  parseBootReport,
  BOOT_LAST_KEY,
  type BootModuleStatus,
} from "./bootGreeting";
import { getWeather } from "./weather";
import {
  formatLocation,
  primePrefetchedLocation,
  refreshLocation,
  startLocationUpdates,
  type LocationSnapshot,
} from "./location";
import MapPanel, { type MapSeed } from "./MapPanel";
import { parseCursorPhrase } from "./cursor";
import { parseAppPhrase, parseBrowserPhrase } from "./apps";
import { parseFilePhrase } from "./files";
import {
  parseGoalCommand,
  isGoalConfirm,
  isGoalCancel,
  runGoal,
  decideGoal,
  cancelGoal,
  rememberGoalState,
  clearGoalState,
  isTaskAnswer,
  initGoalSeries,
  cancelActiveGoal,
  type GoalSession,
  type GoalTaskContext,
  type GoalKind,
  type GoalObservation,
  type GoalAction,
  type GoalStep,
  type GoalOutcome,
  type PaintResult,
} from "./goal";
import {
  parseImagePhrase,
  parseUiPhrase,
  loadLayoutSizes,
  saveLayoutSizes,
  sizeForPanel,
  type SchedulerView,
  type LayoutSizes,
  type UiCommand,
  type UiResult,
  type UiState,
  type UiTarget,
} from "./uiControl";

const loc = (b: Bi, lang: Lang) => b[lang];

/* real painting through the local agent bridge (ROOKI Paint page) */
async function paintDiagramViaAgent(payload: {
  title: string;
  ref?: string;
  strokes: { color: string; width: number; points: number[][] }[];
}): Promise<PaintResult> {
  const body = JSON.stringify(payload);
  const q = new URLSearchParams();
  q.set("title", payload.title);
  if (payload.ref) q.set("ref", payload.ref);
  const siteUrl = `http://127.0.0.1:8766/paint?${q.toString()}`;
  for (const url of ["/agent/paint/draw", "http://127.0.0.1:8766/paint/draw"]) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body });
      if (r.ok) {
        const data = (await r.json()) as { ok: boolean; drawn?: number; imageDataUrl?: string; error?: string };
        return { ...data, siteUrl };
      }
    } catch {
      /* try the next endpoint */
    }
  }
  return { ok: false, error: "agent bridge offline" };
}

/* Fallback module report when the app is opened with ?booted=1 directly
   (no boot report from the loader): probe the same three real modules. */
async function probeBootModules(): Promise<BootModuleStatus[]> {
  let sttState = "degraded";
  let stage = "";
  try {
    const r = await fetch("http://127.0.0.1:8765/health", { signal: AbortSignal.timeout(1200) });
    if (r.ok) {
      const j = await r.json().catch(() => ({}));
      stage = String((j as { stage?: string })?.stage ?? "");
      sttState = !stage || stage === "ready" ? "ok" : "degraded";
    }
  } catch {
    /* STT service not reachable */
  }
  return [
    { label: "Interface", state: "ok" },
    { label: "STT — TinyASR", state: sttState },
    { label: "Voice Out", state: "speechSynthesis" in window ? "ok" : "error" },
  ];
}

export default function App() {
  /* the Electron splash already ran the real boot checks and hands off with ?booted=1 */
  const [booted, setBooted] = useState(() => new URLSearchParams(window.location.search).has("booted"));
  const bootReportRef = useRef<BootModuleStatus[] | null>(
    parseBootReport(new URLSearchParams(window.location.search).get("boot"))
  );
  const bootLocPromiseRef = useRef<Promise<LocationSnapshot> | null>(null);
  const bootPrefetchWeatherRef = useRef<BootPrefetchWeather | null>(null);

  const LABELS: Record<VoiceState, Bi> = {
    idle: bi("Ready", "就绪"),
    listening: bi("Listening…", "聆听中…"),
    thinking: bi("Thinking", "思考中"),
    speaking: bi("Speaking", "正在回应"),
    researching: bi("Researching", "研究中"),
    completed: bi("Done", "完成"),
  };

  const now = () => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
  };

  let msgId = 0;

  const [phase, setPhase] = useState<VoiceState>("idle");
  const [speakOn, setSpeakOn] = useState(true);
  const [bootStage, setBootStage] = useState<"greeting" | "live">("greeting");
  const [bootPopup, setBootPopup] = useState<BootGreetingPopupData | null>(null);
  const [bootSpeechDone, setBootSpeechDone] = useState(false);
  const bootClosedRef = useRef(false);
  const bootAutoCloseRef = useRef<number | null>(null);
  const bootPollRef = useRef<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [researchOpen, setResearchOpen] = useState(false);
  const [researchActive, setResearchActive] = useState(false);
  const [researchView, setResearchView] = useState<ResearchView>("research");
  const [result, setResult] = useState<ResearchResult | null>(null);
  const [images, setImages] = useState<ImageRef[]>([]);
  const [imageLinks, setImageLinks] = useState<ImageRef[]>([]);
  const [imageQuery, setImageQuery] = useState("");
  const [imagesLoading, setImagesLoading] = useState(false);
  const [stackTab, setStackTab] = useState<"research" | "images" | "sched" | "map">("research");
  const [dataOpen, setDataOpen] = useState(false);
  const [diagram, setDiagram] = useState<DiagramView | null>(null);
  const [diagramOpen, setDiagramOpen] = useState(false);
  const [chart, setChart] = useState<ChartData | null>(null);
  const [media, setMedia] = useState<MediaItem | null>(null);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    const voice = settings.ttsVoice || "en_US-hfc_female-medium";
    setTtsVoice(voice);
    /* loading screen reads the TTS server default; system voice falls back to the default Piper voice */
    const bootVoice = voice === "system" ? "en_US-hfc_female-medium" : voice;
    fetch("http://127.0.0.1:8767/v1/default-voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voice: bootVoice }),
    }).catch(() => {});
  }, [settings.ttsVoice]);
  const [trace, setTrace] = useState<TurnTrace[]>([]);
  const [debugOpen, setDebugOpen] = useState(false);
  const [schedOpen, setSchedOpen] = useState(false);
  const [schedHint, setSchedHint] = useState<{ view?: SchedulerView; n: number }>({ n: 0 });
  const [mapOpen, setMapOpen] = useState(false);
  const [mapSeed, setMapSeed] = useState<MapSeed | null>(null);
  const [showBriefing, setShowBriefing] = useState(false);
  const [briefingData, setBriefingData] = useState<BriefingData | null>(null);
  const [layoutSizes, setLayoutSizes] = useState<LayoutSizes>(() => loadLayoutSizes());

  const uiRef = useRef<UiState>({
    researchOpen: false,
    stackTab: "research",
    schedOpen: false,
    mapOpen: false,
    dataOpen: false,
    mediaOpen: false,
    settingsOpen: false,
    hasChart: false,
    hasMedia: false,
    sizes: {},
  });
  uiRef.current = {
    researchOpen,
    stackTab,
    schedOpen,
    mapOpen,
    dataOpen,
    mediaOpen,
    settingsOpen,
    hasChart: !!chart,
    hasMedia: !!media,
    sizes: layoutSizes,
  };
  const mediaRef = useRef<MediaItem | null>(null);
  const mediaPlayingRef = useRef(false);
  mediaRef.current = media;

  useEffect(() => {
    const onMediaState = (e: Event) => {
      const playing = Boolean((e as CustomEvent<{ playing?: boolean }>).detail?.playing);
      mediaPlayingRef.current = playing;
      const cur = getSituation();
      if (cur.media && cur.media.playing !== playing) setSituation({ ...cur, media: { ...cur.media, playing } });
    };
    window.addEventListener("rooki-media-state", onMediaState);
    return () => window.removeEventListener("rooki-media-state", onMediaState);
  }, []);

  const stopMusic = () => {
    window.dispatchEvent(new CustomEvent("rooki-media", { detail: { action: "pause" } }));
    mediaPlayingRef.current = false;
    setMediaOpen(false);
  };

  const langRef = useRef<Lang>("en");
  const replyLangRef = useRef<ReplyLang>("en");

  /* keep ROOKI's character aware of what the app is showing right now */
  useEffect(() => {
    const panels: string[] = [];
    if (researchOpen) panels.push(stackTab === "images" ? "images" : "research");
    if (schedOpen) panels.push("calendar");
    if (mapOpen) panels.push("map");
    if (dataOpen) panels.push(chart ? "chart" : media ? "media player" : "data");
    if (mediaOpen) panels.push("media player");
    if (diagramOpen) panels.push("diagram");
    if (settingsOpen) panels.push("settings");
    if (showBriefing) panels.push("daily briefing");
    const activeTab = settingsOpen
      ? "settings"
      : researchOpen
        ? stackTab
        : schedOpen
          ? "calendar"
          : mapOpen
            ? "map"
            : mediaOpen
              ? "media player"
              : dataOpen
                ? "data"
                : undefined;
    const r = result ?? lastResearchRef.current;
    setSituation({
      panels: [...new Set(panels)],
      activeTab,
      media: media
        ? {
            title: media.track?.title || media.query || "media",
            playing: mediaPlayingRef.current,
            kind: media.kind,
          }
        : null,
      research: r ? r.topic[langRef.current] || r.topic.en : undefined,
    });
  }, [researchOpen, stackTab, schedOpen, mapOpen, dataOpen, mediaOpen, diagramOpen, settingsOpen, showBriefing, media, result, chart]);
  const phaseRef = useRef<VoiceState>("idle");
  const micOnRef = useRef(false);
  const silentSinceRef = useRef(0);
  const bounceLockRef = useRef(false);
  const busyRef = useRef(false);
  const transcribingRef = useRef(false);
  const lastVoiceAtRef = useRef(0);
  const stopTaskRef = useRef<() => void>(() => {});
  const sttPendingRef = useRef(false);
  const asrRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const capTimerRef = useRef<number | null>(null);
  const turnSeqRef = useRef(0);
  const speechSeqRef = useRef(0);
  const speakTimerRef = useRef<number | null>(null);
  const spokenTextRef = useRef("");
  const chatListRef = useRef<HTMLDivElement>(null);
  const turnRef = useRef(false);
  const pendingRef = useRef<string[]>([]);
  const goalRef = useRef<GoalSession | null>(null);
  const followedTasksRef = useRef<Map<string, FollowWatch>>(new Map());
  const lastReminderRef = useRef<Map<string, number>>(new Map());
  const lastUserRef = useRef<string>("");
  const lastResearchRef = useRef<ResearchResult | null>(null);
  const sessionNotesRef = useRef<string[]>([]);
  const [sttText, setSttText] = useState<{ text: string; n: number } | null>(null);
  const [sttBusy, setSttBusy] = useState(false);
  const [sttErr, setSttErr] = useState(false);

  const setPhaseBoth = (s: VoiceState) => {
    if (phaseRef.current !== s) logDebug("state", `${phaseRef.current} -> ${s}`);
    phaseRef.current = s;
    setPhase(s);
    setState(s);
    window.rookiDesktop?.setFloatingState(s);
  };

  /* stream mic/voice amplitude to the minimized card's audio wave rings —
     only when it actually changes/active, so idle sends nothing */
  useEffect(() => {
    const bridge = window.rookiDesktop;
    if (!bridge?.floatingAudio) return;
    let last = -1;
    const id = window.setInterval(() => {
      const lvl = audio.amplitude;
      const active = lvl > 0.005 || phaseRef.current === "speaking";
      const v = active ? Math.round(lvl * 100) / 100 : 0;
      if (v !== last) {
        last = v;
        bridge.floatingAudio?.(v);
      }
    }, 60);
    return () => window.clearInterval(id);
  }, []);

  const pushMsg = (m: Omit<Message, "id">) => {
    logDebug(m.role === "user" ? "input" : "say", m.text);
    setMessages((prev) => [...prev, { ...m, id: ++msgId }]);
  };

  /* feeds the minimized card's conversation history (main keeps recent turns,
     floater renders them scrollable); no-op in a plain browser */
  const floatConversation = (user: string, rooki: string, state?: string) => {
    window.rookiDesktop?.conversation({ user, rooki, state });
  };

  /* after a verified external-app launch, ROOKI steps into the minimized
     card so the freshly opened app gets the screen (Part 4/5) */
  const toolEvent = (name: string, res: ToolResult) => {
    if (name === "app.open" && res.ok && res.verified !== false) {
      window.rookiDesktop?.windowMode("minimized");
    }
  };

  const later = (fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timersRef.current.push(id);
    return id;
  };

  const clearTimers = () => {
    timersRef.current.forEach((id) => clearTimeout(id));
    timersRef.current = [];
  };

  const clearCap = () => {
    if (capTimerRef.current !== null) clearTimeout(capTimerRef.current);
    capTimerRef.current = null;
  };

  const clearSpeakTimer = () => {
    if (speakTimerRef.current !== null) clearTimeout(speakTimerRef.current);
    speakTimerRef.current = null;
  };

  /* cancel any live reply and invalidate its completion callbacks/timers */
  const cancelSpeech = () => {
    speechSeqRef.current++;
    clearSpeakTimer();
    spokenTextRef.current = "";
    stopSpeaking();
  };

  /* ---- daily briefing helpers ---- */
  async function fetchWeatherForBriefing(): Promise<WeatherData | null> {
    try {
      /* only a fresh device fix; never stale saved or approximate location */
      const snap = await refreshLocation({ allowApprox: false });
      const location = snap.location && !snap.location.approximate ? snap.location : null;
      if (!location) return null;
      const weather = await getWeather(location);
      if (!weather || weather.stale) return null;
      return {
        temp: Math.round(weather.current.temperature),
        condition: weather.current.condition,
        rain: weather.forecast[0]?.rainChance || 0,
        location: formatLocation(location),
        high: Math.round(weather.forecast[0]?.high || weather.current.temperature),
        low: Math.round(weather.forecast[0]?.low || weather.current.temperature),
      };
    } catch {
      return null;
    }
  }

  function fetchScheduleSummary(): ScheduleSummary | null {
    try {
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const end = start + 86400000;
      const tasks = listTasks({ status: ["scheduled"], from: start, to: end });
      if (!tasks.length) return null;
      return {
        total: tasks.length,
        important: tasks.slice(0, 3).map((t) => ({
          title: t.title,
          time: t.nextRunAt
            ? new Date(t.nextRunAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
            : "",
        })),
      };
    } catch {
      return null;
    }
  }

  function fetchSystemStatus(): SystemStatusItem[] {
    const items: SystemStatusItem[] = [];
    items.push({ name: "Core", status: "live" });
    items.push({ name: "AI", status: anyProviderConfigured(settings) ? "live" : "offline" });
    items.push({ name: "STT", status: sttErr ? "offline" : "live" });
    return items;
  }

  useEffect(
    () => () => {
      clearTimers();
      clearCap();
      clearSpeakTimer();
      stopSpeaking();
      stopMic();
    },
    []
  );

  /* scheduler engine — restart recovery + due-task firing */
  useEffect(() => {
    if (!booted) return;
    startScheduler();
  }, [booted]);

  /* alarm + speak reminders/notifications (speech queued — never cuts a reply) */
  useEffect(() => {
    if (!booted) return;
    return onNotification((n) => {
      if (n.taskId) lastReminderRef.current.set(n.taskId, Date.now());
      const note = `${n.missed ? "Missed" : "Reminder"}: ${n.title}${n.message ? ` — ${n.message}` : ""}`;
      window.rookiDesktop?.notify({ text: note });
      playAlarm();
      if (!speakOn) return;
      const lang = langRef.current;
      const msg = n.message ? `. ${n.message}` : "";
      const line = n.missed ? `${n.title}${msg}` : `${lang === "en" ? "Reminder." : "提醒。"} ${n.title}${msg}`;
      window.setTimeout(() => {
        resetRecord();
        speakQueued(line, replyLangRef.current, () => resetRecord());
      }, 900);
    });
  }, [booted, speakOn]);

  /* follow-up watch: keep an eye on tasks ROOKI created until they finish */
  const followTask = (id: string, title?: string) => {
    const t = getTask(id);
    followedTasksRef.current.set(id, {
      title: t?.title ?? title ?? "Task",
      status: t?.status ?? "scheduled",
      lastRunAt: t?.lastRunAt,
    });
  };

  useEffect(() => {
    if (!booted) return;
    for (const t of listTasks({ status: ["scheduled", "snoozed", "running"] })) {
      if (t.metadata?.followed === true && !followedTasksRef.current.has(t.id)) followTask(t.id, t.title);
    }
    const iv = setInterval(() => {
      const map = followedTasksRef.current;
      for (const [id, watch] of [...map.entries()]) {
        const out = followTaskTick(watch, getTask(id));
        if (out.watch) map.set(id, out.watch);
        else map.delete(id);
        if (!out.notice) continue;
        const zh = langRef.current === "zh";
        const title = out.notice.title;
        const text =
          out.notice.kind === "completed"
            ? zh ? `任务已完成：${title}` : `Task completed: ${title}`
            : out.notice.kind === "failed"
              ? zh ? `任务失败：${title}` : `Task failed: ${title}`
              : out.notice.kind === "cancelled"
                ? zh ? `任务已取消：${title}` : `Task cancelled: ${title}`
                : zh ? `任务已运行：${title}` : `Task ran: ${title}`;
        pushMsg({ role: "ai", text, accent: STATE_COLORS.completed.accent });
        floatConversation("", text, "completed");
        const justReminded = Date.now() - (lastReminderRef.current.get(id) ?? 0) < 8000;
        if (!justReminded) {
          window.rookiDesktop?.notify({ text });
          if (speakOn) {
            resetRecord();
            speakQueued(text, replyLangRef.current, () => resetRecord());
          }
        }
      }
    }, 2000);
    return () => clearInterval(iv);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [booted, speakOn]);

  /* daily briefing — first login of day only */
  useEffect(() => {
    if (!booted || bootStage !== "live") return;
    if (!isFirstLoginToday()) return;

    const loadBriefing = async () => {
      const greeting = getTimeGreeting();
      const weather = await fetchWeatherForBriefing();
      const schedule = fetchScheduleSummary();
      const systemStatus = fetchSystemStatus();

      setBriefingData({
        greeting: greeting.text,
        period: greeting.period,
        weather,
        schedule,
        systemStatus,
        horoscope: null,
      });
      setShowBriefing(true);
      markBriefingShown();
    };

    loadBriefing();
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [booted, bootStage]);

  /* the main process started location + address + weather while loading.html
     was on screen; take that prefetch first and only fall back to a fresh
     renderer detect when it is unavailable */
  useEffect(() => {
    if (!bootLocPromiseRef.current) {
      bootLocPromiseRef.current = (async () => {
        try {
          const pre = await window.rookiDesktop?.getBootPrefetch?.();
          if (pre?.ok && pre.location) {
            bootPrefetchWeatherRef.current = pre.weather;
            return primePrefetchedLocation(pre.location, pre.address);
          }
        } catch {
          /* fall through to renderer detection */
        }
        return refreshLocation({ allowApprox: true });
      })();
    }
  }, []);

  /* background location refresh while the app is visible; cleaned up on exit */
  useEffect(() => {
    if (!booted) return;
    return startLocationUpdates(5 * 60 * 1000);
  }, [booted]);

  /* close the welcome popup: cut speech, mount the layout, then listening kicks
     in (the auto-mic effect waits for bootStage === "live") */
  const clearBootPoll = () => {
    if (bootPollRef.current !== null) {
      window.clearInterval(bootPollRef.current);
      bootPollRef.current = null;
    }
  };

  const closeBootGreeting = () => {
    if (bootClosedRef.current) return;
    bootClosedRef.current = true;
    clearBootPoll();
    if (bootAutoCloseRef.current !== null) {
      window.clearTimeout(bootAutoCloseRef.current);
      bootAutoCloseRef.current = null;
    }
    cancelSpeech();
    resetRecord();
    setBootStage("live");
  };

  const scheduleBootClose = (ms: number) => {
    if (bootClosedRef.current) return;
    if (bootAutoCloseRef.current !== null) window.clearTimeout(bootAutoCloseRef.current);
    bootAutoCloseRef.current = window.setTimeout(() => closeBootGreeting(), ms);
  };

  /* spoken boot announcement - greeting, dynamic loaded modules, live location,
     weather and local time. Waits briefly for prefetched location/weather and
     falls back gracefully without inventing anything. */
  const bootSpokenRef = useRef(false);
  useEffect(() => {
    if (!booted || bootSpokenRef.current) return;
    let cancelled = false;
    const run = async () => {
      const deadline = Date.now() + 3500;
      const pendingLoc = bootLocPromiseRef.current ?? refreshLocation({ allowApprox: true });
      const locSnap = await Promise.race([
        pendingLoc,
        new Promise<null>((res) => setTimeout(() => res(null), Math.max(0, deadline - Date.now()))),
      ]);
      const loc = locSnap?.location ?? null;
      const weatherTile = (data: NonNullable<Awaited<ReturnType<typeof getWeather>>>) => ({
        temp: Math.round(data.current.temperature),
        condition: data.current.condition,
        rain: data.forecast[0]?.rainChance || 0,
        high: Math.round(data.forecast[0]?.high ?? data.current.temperature),
        low: Math.round(data.forecast[0]?.low ?? data.current.temperature),
      });
      const locDisplay = (l: NonNullable<LocationSnapshot["location"]>) =>
        l.approximate ? `${formatLocation(l)} (approximate)` : formatLocation(l);
      let weather = null as Awaited<ReturnType<typeof getWeather>>;
      let w: BootPrefetchWeather | null = loc ? bootPrefetchWeatherRef.current : null;
      if (loc && !w) {
        const remaining = Math.max(0, deadline - Date.now());
        if (remaining > 150) {
          weather = await Promise.race([
            getWeather(loc).catch(() => null),
            new Promise<null>((res) => setTimeout(() => res(null), remaining)),
          ]);
        }
        if (weather?.stale) weather = null;
        w = weather ? weatherTile(weather) : null;
      }
      const modules =
        bootReportRef.current && bootReportRef.current.length
          ? bootReportRef.current
          : await probeBootModules();
      if (cancelled) return;

      const lang = langRef.current;
      const prevGreeting = (() => {
        try {
          return localStorage.getItem(BOOT_LAST_KEY) || undefined;
        } catch {
          return undefined;
        }
      })();
      const spokenLoc = loc && !loc.approximate && loc.city ? loc : null;
      const greetingInput = {
        now: new Date(),
        master: settings.masterName || "Master",
        lang,
        modules,
        location: spokenLoc ? { city: spokenLoc.city, region: spokenLoc.region, country: spokenLoc.country } : null,
        weather: w,
        previousGreeting: prevGreeting,
      };
      let line = buildBootAnnouncement(greetingInput);
      /* the AI decides the actual welcome and its vibe from time, system
         states, weather and its character; the builder above is fallback */
      if (anyProviderConfigured(settings) && lang === "en") {
        const prompt = buildBootAiPrompt(greetingInput, settings.assistantName || "ROOKI");
        let ai: string | null = null;
        let why = "";
        try {
          const res = await llmChatResult(settings, prompt.system, prompt.user, {
            purpose: "chat",
            maxTokens: 220,
            temperature: 1.0,
            timeoutMs: 15000,
          });
          if (res.ok) ai = res.text;
          else why = `${res.error.type}: ${res.error.message}`;
        } catch (e) {
          why = e instanceof Error ? e.message : String(e);
        }
        if (cancelled) return;
        const clean = ai ? speechClean(ai).replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim() : "";
        if (clean.length >= 12 && clean.length <= 700) line = ensureBootStates(clean, greetingInput);
        logDebug(
          "boot",
          clean ? "ai greeting" : "fallback greeting",
          clean ? line.slice(0, 300) : `${why || "empty response"} | ${line.slice(0, 200)}`
        );
      }
      if (cancelled || bootSpokenRef.current) return;
      bootSpokenRef.current = true;
      try {
        localStorage.setItem(BOOT_LAST_KEY, line);
      } catch {
        /* storage unavailable */
      }
      const greeting = line.split(/[.!。]/)[0].trim() || line;
      const now = new Date();
      const locale = lang === "zh" ? "zh-CN" : "en-US";
      const popupTime = now.toLocaleTimeString(locale, {
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      });
      const popupDay = now.toLocaleDateString(locale, { weekday: "long" });
      const popupDate = now.toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });
      setBootPopup({
        line,
        greeting,
        lang,
        modules,
        location: loc ? locDisplay(loc) : null,
        weather: w,
        time: popupTime,
        day: popupDay,
        date: popupDate,
        pending: !loc || !w,
      });
      /* the greeting starts on the deadline even if the OS fix or weather
         arrives later: backfill the popup as soon as the live data lands */
      if (!loc || !w) {
        void (async () => {
          const snap2 = locSnap ?? (await pendingLoc.catch(() => null));
          const loc2 = snap2?.location ?? null;
          if (!loc2) return;
          let w2: BootPrefetchWeather | null = w ?? bootPrefetchWeatherRef.current;
          if (!w2) {
            const data2 = weather ?? (await getWeather(loc2).catch(() => null));
            if (data2 && !data2.stale) w2 = weatherTile(data2);
          }
          if (cancelled || !w2) return;
          setBootPopup((prev) =>
            prev
              ? {
                  ...prev,
                  location: prev.location ?? locDisplay(loc2),
                  weather: prev.weather ?? w2,
                  pending: false,
                }
              : prev
          );
        })();
      }
      pushMsg({ role: "ai", text: line, accent: STATE_COLORS.completed.accent });
      floatConversation("", line, "completed");
      let speechSettled = false;
      const finishBootSpeech = () => {
        if (speechSettled || bootClosedRef.current) return;
        speechSettled = true;
        setBootSpeechDone(true);
        resetRecord();
        clearBootPoll();
        scheduleBootClose(1000);
      };
      if (speakOn) {
        resetRecord();
        clearBootPoll();
        const started = speak(line, lang, { rate: 0.97, pitch: 1.03 }, finishBootSpeech);
        if (!started) {
          setBootSpeechDone(true);
          scheduleBootClose(2500);
        } else {
          /* onend can be dropped in Electron: poll the synth/audio state and
             settle only after speech actually started AND stopped. Never close
             on a guessed timer before the greeting has been fully spoken. */
          let everSpoke = false;
          bootPollRef.current = window.setInterval(() => {
            if (bootClosedRef.current) {
              clearBootPoll();
              return;
            }
            const synth = window.speechSynthesis;
            const active = !!synth?.speaking || !!synth?.pending || audio.state === "speaking";
            if (active) {
              everSpoke = true;
              return;
            }
            if (everSpoke) finishBootSpeech();
          }, 200);
        }
      } else {
        setBootSpeechDone(true);
        scheduleBootClose(2500);
      }
    };
    void run();
    return () => {
      cancelled = true;
      clearBootPoll();
    };
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [booted]);

  /* memory maintenance — decay old memories on boot */
  useEffect(() => {
    if (!booted) return;
    /* a closing app ends the previous chat's task - never resume it automatically */
    clearGoalState();
    applyMemoryDecay();
  }, [booted]);

  /* tools open panels contextually (scheduler / map); map events are buffered
     here so they survive the panel mounting on the same tick */
  useEffect(() => {
    let mapSeq = 0;
    const openMap = () => {
      setMapOpen(true);
      setStackTab("map");
    };
    const onSched = (e: Event) => {
      const view = (e as CustomEvent).detail?.view as string | undefined;
      setSchedOpen(true);
      setStackTab("sched");
      if (view) {
        const v: SchedulerView = view === "list" ? "reminders" : (view as SchedulerView);
        setSchedHint((h) => ({ view: v, n: h.n + 1 }));
      }
    };
    const onMap = () => openMap();
    const onLocate = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      setMapSeed({
        id: ++mapSeq,
        kind: "locate",
        query: String(d.query ?? ""),
        results: Array.isArray(d.results) ? d.results : [],
        origin: d.origin ?? null,
      });
      openMap();
    };
    const onRoute = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (!d) return;
      setMapSeed({ ...d, id: ++mapSeq, kind: "route" });
      openMap();
    };
    const onPlace = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      setMapSeed({
        id: ++mapSeq,
        kind: "place",
        query: d.query ? String(d.query) : undefined,
        name: d.name ? String(d.name) : undefined,
        latitude: typeof d.latitude === "number" ? d.latitude : undefined,
        longitude: typeof d.longitude === "number" ? d.longitude : undefined,
      });
      openMap();
    };
    window.addEventListener("rooki-scheduler-open", onSched);
    window.addEventListener("rooki-map-open", onMap);
    window.addEventListener("rooki-map-locate", onLocate);
    window.addEventListener("rooki-map-route", onRoute);
    window.addEventListener("rooki-map-place", onPlace);
    return () => {
      window.removeEventListener("rooki-scheduler-open", onSched);
      window.removeEventListener("rooki-map-open", onMap);
      window.removeEventListener("rooki-map-locate", onLocate);
      window.removeEventListener("rooki-map-route", onRoute);
      window.removeEventListener("rooki-map-place", onPlace);
    };
  }, []);

  /* interface control: switch tabs or open/close panels on command */
  useEffect(() => {
    const onUi = (e: Event) => {
      const d = (e as CustomEvent<{ command?: UiCommand; result?: UiResult }>).detail;
      if (!d?.command) return;
      const { action, target } = d.command;
      const cur = uiRef.current;
      const next: UiState = { ...cur };
      const label = (t: UiTarget) =>
        t === "all"
          ? "all panels"
          : t === "calendar"
            ? "the calendar"
            : t === "map"
              ? "the map"
              : t === "settings"
                ? "settings"
                : t === "chart"
                  ? "the chart"
                  : t === "media"
                    ? "the media player"
                    : `the ${t} tab`;
      const show = (): string | null => {
        switch (target) {
          case "research":
            next.researchOpen = true;
            next.stackTab = "research";
            return null;
          case "images":
            next.researchOpen = true;
            next.stackTab = "images";
            return null;
          case "calendar":
            next.schedOpen = true;
            next.stackTab = "sched";
            if (d.command?.view) setSchedHint((h) => ({ view: d.command!.view, n: h.n + 1 }));
            return null;
          case "map":
            next.mapOpen = true;
            next.stackTab = "map";
            return null;
          case "settings":
            next.settingsOpen = true;
            return null;
          case "chart":
            if (!next.hasChart) return "There's no chart to show yet.";
            next.dataOpen = true;
            return null;
          case "media":
            if (!next.hasMedia) return "Nothing is playing right now.";
            next.dataOpen = true;
            next.mediaOpen = true;
            return null;
          default:
            return "That panel doesn't exist.";
        }
      };
      const close = () => {
        switch (target) {
          case "research":
          case "images":
            next.researchOpen = false;
            break;
          case "calendar":
            next.schedOpen = false;
            break;
          case "map":
            next.mapOpen = false;
            break;
          case "settings":
            next.settingsOpen = false;
            break;
          case "chart":
            next.dataOpen = false;
            break;
          case "media":
            next.mediaOpen = false;
            break;
          case "all":
            next.researchOpen = false;
            next.schedOpen = false;
            next.mapOpen = false;
            next.dataOpen = false;
            next.mediaOpen = false;
            next.settingsOpen = false;
            break;
        }
      };
      const active = (s: UiState) => {
        switch (target) {
          case "research":
            return s.researchOpen && s.stackTab === "research";
          case "images":
            return s.researchOpen && s.stackTab === "images";
          case "calendar":
            return s.schedOpen && s.stackTab === "sched";
          case "map":
            return s.mapOpen && s.stackTab === "map";
          case "settings":
            return s.settingsOpen;
          case "chart":
            return s.dataOpen && s.hasChart;
          case "media":
            return s.dataOpen && s.mediaOpen && s.hasMedia;
          default:
            return s.researchOpen || s.schedOpen || s.mapOpen || s.dataOpen || s.mediaOpen || s.settingsOpen;
        }
      };
      const before = active(cur);
      let error: string | null = null;
      if (action === "resize") {
        /* size-only command: keep visibility as-is, just restyle the panel */
        if (cur.sizes[target as keyof LayoutSizes] === d.command.size) {
          d.result = { ok: true, message: `${label(target)} is already ${d.command.size} size.`, state: cur };
          return;
        }
      } else if (action === "close") close();
      else if (action === "toggle") {
        if (before) close();
        else error = show();
      } else error = show();
      if (error) {
        d.result = { ok: false, error, message: error };
        return;
      }
      if (!next.researchOpen && (next.stackTab === "research" || next.stackTab === "images"))
        next.stackTab = next.schedOpen ? "sched" : next.mapOpen ? "map" : "research";
      if (!next.schedOpen && next.stackTab === "sched")
        next.stackTab = next.researchOpen ? "research" : next.mapOpen ? "map" : "research";
      if (!next.mapOpen && next.stackTab === "map")
        next.stackTab = next.researchOpen ? "research" : next.schedOpen ? "sched" : "research";
      const sized =
        d.command.size &&
        (target === "research" || target === "images" || target === "calendar" || target === "map" || target === "chart" || target === "media")
          ? target
          : null;
      if (sized && d.command.size) next.sizes = { ...cur.sizes, [sized]: d.command.size };
      const after = active(next);
      const ok =
        action === "resize" ? !!sized : action === "close" ? !after : action === "show" ? after : after !== before;
      let message = "";
      if (!ok) message = "That didn't work.";
      else if (action === "resize")
        message = `Set ${label(target)} to ${d.command.size} size${sized && !before ? " (it opens at that size next time it's shown)" : ""}.`;
      else if (action === "close") message = target === "all" ? "Closed all panels." : `Closed ${label(target)}.`;
      else if (action === "toggle") message = `${after ? "Opened" : "Closed"} ${label(target)}.`;
      else if (target === "research" || target === "images") message = `Switched to ${label(target)}${d.command.size ? ` (${d.command.size} size)` : ""}.`;
      else if (target === "calendar") {
        const v = d.command.view;
        message =
          v === "month"
            ? "Opened the monthly calendar."
            : v === "day"
              ? "Opened the day view."
              : v === "reminders"
                ? "Opened your reminders."
                : v === "schedules"
                  ? "Opened your schedules."
                  : "Opened the calendar.";
        if (d.command.size) message += ` Size: ${d.command.size}.`;
      }
      else if (target === "map") message = `Opened the map.${d.command.size ? ` Size: ${d.command.size}.` : ""}`;
      else if (target === "settings") message = "Opened settings.";
      else if (target === "chart") message = `Showing the chart.${d.command.size ? ` Size: ${d.command.size}.` : ""}`;
      else message = `Showing the media player.${d.command.size ? ` Size: ${d.command.size}.` : ""}`;
      const wasResearchOpen = cur.researchOpen;
      uiRef.current = next;
      if (next.researchOpen !== cur.researchOpen) setResearchOpen(next.researchOpen);
      if (next.stackTab !== cur.stackTab) setStackTab(next.stackTab);
      if (next.schedOpen !== cur.schedOpen) setSchedOpen(next.schedOpen);
      if (next.mapOpen !== cur.mapOpen) setMapOpen(next.mapOpen);
      if (next.dataOpen !== cur.dataOpen) setDataOpen(next.dataOpen);
      if (next.mediaOpen !== cur.mediaOpen) setMediaOpen(next.mediaOpen);
      if (next.settingsOpen !== cur.settingsOpen) setSettingsOpen(next.settingsOpen);
      if (next.sizes !== cur.sizes) {
        setLayoutSizes(next.sizes);
        saveLayoutSizes(next.sizes);
      }
      if (wasResearchOpen && !next.researchOpen) setResearchActive(false);
      d.result = { ok, message, error: ok ? undefined : "The interface didn't change.", state: next };
    };
    window.addEventListener("rooki-ui", onUi);
    return () => window.removeEventListener("rooki-ui", onUi);
  }, []);

  /* image search results open the Images tab directly */
  useEffect(() => {
    const onImgs = (e: Event) => {
      const d = (e as CustomEvent<{ action?: string; images?: ImageRef[]; links?: ImageRef[]; query?: string }>).detail;
      if (!d) return;
      if (d.action === "loading") {
        setImages([]);
        setImageLinks([]);
        setImageQuery(String(d.query ?? ""));
        setImagesLoading(true);
        setResearchOpen(true);
        setStackTab("images");
      } else if (d.action === "set") {
        setImages(Array.isArray(d.images) ? d.images : []);
        setImageLinks(Array.isArray(d.links) ? d.links : []);
        if (d.query) setImageQuery(String(d.query));
        setImagesLoading(false);
        setResearchOpen(true);
        setStackTab("images");
      }
    };
    window.addEventListener("rooki-images", onImgs);
    return () => window.removeEventListener("rooki-images", onImgs);
  }, []);

  /* session summary on leave — consumed once at next boot, never repeats */
  useEffect(() => {
    const flush = () => {
      const notes = sessionNotesRef.current;
      if (!notes.length) return;
      /* no-LLM path: journal the raw goals as a one-slot summary */
      saveSessionSummary(
        { topic: notes[notes.length - 1], highlights: notes.slice(0, -1), ts: Date.now() },
        langRef.current
      );
      sessionNotesRef.current = [];
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  /* phases → css colors */
  const col = STATE_COLORS[phase];

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--brand-dot", col.core);
    root.style.setProperty("--label-color", col.accent);
    root.style.setProperty("--line-color", col.accent);
  }, [col]);

  /* ---------------- voice handling (always-on) ---------------- */

  /* one cap timer per utterance; stale caps from earlier turns are cleared */
  const armCap = (delay = 20000) => {
    clearCap();
    capTimerRef.current = window.setTimeout(() => {
      capTimerRef.current = null;
      if (phaseRef.current !== "listening" || !micOnRef.current) return;
      /* never cut the user off mid-sentence: the cap only catches a stuck listener */
      if (isSpeaking() || audio.level > 0.12 || Date.now() - lastVoiceAtRef.current < 2600) {
        armCap(1500);
        return;
      }
      void transcribeUtterance();
    }, delay);
  };

  const resumeListening = () => {
    if (!micOnRef.current) {
      setPhaseBoth("idle");
      return;
    }
    clearCap();
    if (!isMicLive()) {
      /* real state: the stream died, so never show "listening" — reacquire it */
      setPhaseBoth("idle");
      startMic(getInputDeviceId() ?? undefined).then((r) => {
        if (!r.ok || !micOnRef.current || phaseRef.current !== "idle") return;
        resetRecord();
        startRecord();
        if (!isRecording()) return;
        setPhaseBoth("listening");
        armCap();
      });
      return;
    }
    resetRecord(); /* drop speech captured while ROOKI was talking */
    startRecord();
    if (!isRecording()) {
      setPhaseBoth("idle");
      return;
    }
    setPhaseBoth("listening");
    armCap();
  };

  const transcribeUtterance = async () => {
    if (transcribingRef.current || phaseRef.current !== "listening") return;
    if (isSpeaking()) {
      armCap(); /* own speech still audible - check again later */
      return;
    }
    const q = quietRemaining();
    if (q > 0) {
      armCap(q + 80); /* short echo tail - recheck right after it, not 15s later */
      return;
    }
    transcribingRef.current = true;
    clearCap();
    const t0 = performance.now();
    let stayThinking = false;
    try {
      const blob = await stopRecord();
      if (!micOnRef.current) return;
      startRecord();
      if (!blob || blob.size <= 4096) return; /* noise only - keep listening */
      setSttBusy(true);
      setPhaseBoth("thinking");
      stayThinking = true;
      const { text, language } = await transcribe(blob);
      if (text) {
        asrRef.current = Math.round(performance.now() - t0);
        const replyLang = detectLang(text, language);
        replyLangRef.current = replyLang;
        const lang: Lang = replyLang === "zh" ? "zh" : "en";
        langRef.current = lang;
        /* show the transcript in the input, then auto-send it */
        setSttText({ text, n: Date.now() });
        sttPendingRef.current = true;
        later(() => {
          if (!sttPendingRef.current) return; /* already submitted manually */
          sttPendingRef.current = false;
          send(text);
          if (phaseRef.current === "thinking" && !turnRef.current && !busyRef.current) resumeListening();
        }, 350);
      } else {
        stayThinking = false;
      }
    } catch {
      stayThinking = false;
      setSttErr(true);
      later(() => setSttErr(false), 2600);
    } finally {
      setSttBusy(false);
      transcribingRef.current = false;
      const ph = phaseRef.current as string;
      if (!stayThinking && ph === "thinking")
        setPhaseBoth(micOnRef.current ? "listening" : "idle");
      if ((phaseRef.current as string) === "listening") armCap();
    }
  };

  const startListening = () => {
    setSttErr(false);
    micOnRef.current = true;
    cancelSpeech(); /* interrupt ROOKI's own speech - user is talking now */
    resumeListening();
    /* NOTE: callers already ran startMic(deviceId) - do NOT open a second
       stream here; leaked duplicate captures degraded recognition */
  };

  /* barge-in: the ONE thing that can cut ROOKI off mid-answer. Normal
     transcription is suspended while speaking (no echo loop); this monitor
     listens only for the interrupt phrase. */
  const INTERRUPT_RE =
    /(^|[^a-z])stop([^a-z]|$)|stop talking|stop speaking|shut up|quiet|enough|pause|hold on|never ?mind|rooki ?stop|停|停下|停一下|别说了|别讲了|住口|闭嘴|安静|暂停/i;

  const bargeIn = () => {
    cancelSpeech();
    sttPendingRef.current = false;
    setPhaseBoth("listening");
    resetRecord();
    startRecord();
    armCap();
  };

  /* Ignore a transcript that is just an echo of what ROOKI is saying; a short
     user interrupt ("stop") still works. */
  const checkInterrupt = async () => {
    if (transcribingRef.current || !isSpeaking()) return;
    transcribingRef.current = true;
    try {
      const blob = await stopRecord();
      resetRecord();
      startRecord();
      if (!blob || blob.size <= 4096) return; /* noise only - keep listening */
      const { text } = await transcribe(blob);
      if (!text || !isSpeaking() || phaseRef.current !== "speaking") return;
      if (looksLikeSpokenEcho(text, spokenTextRef.current)) return;
      if (INTERRUPT_RE.test(text)) bargeIn();
      /* anything else the mic picked up while ROOKI spoke is DISCARED -
         it never becomes a turn, so no echo loop */
    } catch {
      /* STT hiccup - ignore, keep monitoring */
    } finally {
      transcribingRef.current = false;
    }
  };

  const micFailMsg = (r: MicResult) => {
    const zh = langRef.current === "zh";
    if (r.reason === "denied")
      return zh
        ? "麦克风权限被拒绝——请在浏览器地址栏的锁形图标里允许麦克风，然后点一下麦克风按钮重试。"
        : "Microphone permission was blocked. Allow it via the lock icon in the address bar, then toggle the mic again.";
    if (r.reason === "nomic")
      return zh ? "没有检测到麦克风设备。" : "No microphone device was detected.";
    if (r.reason === "busy")
      return zh ? "麦克风正被另一个应用占用。" : "The microphone is in use by another app.";
    if (r.reason === "insecure")
      return zh
        ? "麦克风需要安全上下文——请通过 http://localhost:5173 打开页面，不要用局域网 IP。"
        : "Mic access needs a secure context — open http://localhost:5173 instead of a LAN IP.";
    return zh ? "无法访问麦克风——请改用文字输入。" : "Microphone unavailable — typing works instead.";
  };

  const toggleVoice = () => {
    if (micOnRef.current) {
      micOnRef.current = false;
      clearCap();
      stopListening();
      /* let an in-flight answer finish; otherwise go idle */
      if (phaseRef.current !== "speaking" && phaseRef.current !== "thinking")
        setPhaseBoth("idle");
      return;
    }
    startMic(getInputDeviceId()).then((r) => {
      if (!r.ok) {
        pushMsg({ role: "ai", text: micFailMsg(r) });
        return;
      }
      if (!micOnRef.current) startListening();
    });
  };

  /* voice-first: auto-start the mic only after the welcome popup has closed,
     retry on the first interaction */
  useEffect(() => {
    if (!booted || bootStage !== "live") return;
    const kick = () => {
      if (micOnRef.current) return;
      startMic(getInputDeviceId() ?? undefined).then((r) => {
        if (r.ok) {
          startListening();
          window.removeEventListener("pointerdown", kick);
          window.removeEventListener("keydown", kick);
        }
      });
    };
    kick();
    window.addEventListener("pointerdown", kick);
    window.addEventListener("keydown", kick);
    return () => {
      window.removeEventListener("pointerdown", kick);
      window.removeEventListener("keydown", kick);
    };
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [booted, bootStage]);

  /* dead-default safety net: if the auto-picked input shows sustained silence,
     try ONE other input, then stop and point the user at Settings. Repeating
     is a livelock — silence can just be a quiet room, not a dead device. */
  const micBounceUsedRef = useRef(false);
  const bounceIfSilent = async () => {
    if (micBounceUsedRef.current || bounceLockRef.current || transcribingRef.current) return;
    if (!micOnRef.current || !canRetargetMic()) return;
    micBounceUsedRef.current = true;
    bounceLockRef.current = true;
    stopMic();
    const id = await retargetMic();
    bounceLockRef.current = false;
    const zh = langRef.current === "zh";
    if (id) {
      pushMsg({
        role: "ai",
        text: zh
          ? `默认麦克风没有信号，已尝试另一输入设备。`
          : `Default mic had no signal — tried another input device.`,
      });
      startRecord();
      armCap();
    } else {
      pushMsg({
        role: "ai",
        text: zh
          ? `未找到有信号的麦克风——请在设置 → 麦克风里手动选择能收音的设备。`
          : `No mic with signal found — pick the working device under Settings → Microphone.`,
      });
    }
  };

  /* utterance segmentation: end after a real pause (~2.6s) following speech,
     long enough to survive natural mid-sentence pauses */
  useEffect(() => {
    if (phase !== "listening" && phase !== "researching") return;
    let speechSince = 0;
    let silenceSince = 0;
    const iv = setInterval(() => {
      if (isSpeaking()) {
        /* ROOKI's own reply is audible - don't let the mic turn it into a user utterance.
           The short post-speech echo tail is handled at transcription time instead of
           muting the mic here, so the user's next sentence is heard immediately. */
        speechSince = 0;
        silenceSince = 0;
        silentSinceRef.current = 0;
        return;
      }
      const SPEECH_START = 0.15; // ponytail: raised from 0.07 - noise was self-triggering
      const MIN_SPEECH_MS = 350; // ignore sub-second blips
      if (audio.level > 0.1) lastVoiceAtRef.current = Date.now();
      if (audio.level > SPEECH_START) {
        silenceSince = 0;
        silentSinceRef.current = 0;
        speechSince = speechSince || Date.now();
      } else {
        if (!silentSinceRef.current) silentSinceRef.current = Date.now();
        else if (Date.now() - silentSinceRef.current > 8000) {
          silentSinceRef.current = 0;
          bounceIfSilent();
        }
        if (speechSince) {
          if (Date.now() - speechSince < MIN_SPEECH_MS) return;
          silenceSince = silenceSince || Date.now();
          if (Date.now() - silenceSince > 2600) {
            speechSince = 0;
            silenceSince = 0;
            transcribeUtterance();
          }
        }
      }
    }, 120);
    return () => clearInterval(iv);
  }, [phase]);

  /* interrupt monitor: active only while ROOKI is mid-answer. Picks up a
     mic burst followed by ~700ms silence, or a sustained ~1.5s burst
     (interrupt spoken OVER the voice), and runs it through the interrupt
     keyword check. Non-matching audio is dropped silently. */
  useEffect(() => {
    if (phase !== "speaking") return;
    let burstActive = false;
    let burstT0 = 0;
    let gapSince = 0;
    let durFired = false;
    let pending: number | null = null;
    const finalize = () => {
      if (pending || transcribingRef.current) return;
      pending = window.setTimeout(() => {
        pending = null;
        if (phaseRef.current !== "speaking" || !isSpeaking()) return;
        checkInterrupt();
      }, 250);
    };
    const iv = window.setInterval(() => {
      if (!isSpeaking() || !micOnRef.current) {
        /* answer done (or mic off) — normal timers handle the transition */
        burstActive = false;
        gapSince = 0;
        return;
      }
      if (audio.level > 0.18) {
        gapSince = 0;
        if (!burstActive) {
          burstActive = true;
          burstT0 = Date.now();
        }
        if (!durFired && Date.now() - burstT0 >= 1500) {
          durFired = true; /* one duration check per answer */
          finalize();
        }
      } else {
        if (burstActive) gapSince += 120;
        if (burstActive && gapSince >= 700) {
          burstActive = false;
          finalize();
        } else if (gapSince >= 700) {
          gapSince = 0;
        }
      }
    }, 120);
    return () => {
      window.clearInterval(iv);
      if (pending) window.clearTimeout(pending);
    };
  }, [phase]);

  /* watchdog: if nothing is in flight and the phase is stuck idle/completed
     (lost timer, dead speech callback), return to listening with a clean buffer */
  useEffect(() => {
    const iv = setInterval(() => {
      if (!micOnRef.current || busyRef.current || turnRef.current || transcribingRef.current) return;
      const s = phaseRef.current;
      if (s !== "idle" && s !== "completed") return;
      if (isSpeaking()) return;
      if (!isMicLive()) {
        startMic(getInputDeviceId() ?? undefined).then((r) => {
          if (r.ok && micOnRef.current) resumeListening();
        });
        return;
      }
      resumeListening();
    }, 2500);
    return () => clearInterval(iv);
  }, []);

  /* ---------------- answering ---------------- */

  const finishSpeaking = (seq: number) => {
    if (seq !== speechSeqRef.current) return;
    setPhaseBoth("completed");
    clearSpeakTimer();
    speakTimerRef.current = window.setTimeout(() => {
      speakTimerRef.current = null;
      if (seq !== speechSeqRef.current) return;
      resumeListening();
    }, 200);
  };

  /* Phase follows the real utterance lifecycle (onEnd/watchdog) instead of a
     guessed duration, so hearing never resumes while ROOKI is still talking. */
  const startAnswerSpeech = (text: string, spoken: string | undefined, emotion?: string) => {
    const seq = ++speechSeqRef.current;
    clearSpeakTimer();
    const line = spoken ?? text;
    spokenTextRef.current = line;
    resetRecord(); /* clear mic buffer so ROOKI's own voice isn't transcribed */
    setPhaseBoth("speaking");
    const started =
      speakOn && line
        ? speak(line, replyLangRef.current, emotionStyle(emotion ?? ""), () => finishSpeaking(seq))
        : false;
    logDebug("speak", started ? "tts started" : "silent", line.slice(0, 240));
    if (!started) {
      speakTimerRef.current = window.setTimeout(() => {
        speakTimerRef.current = null;
        if (seq === speechSeqRef.current) finishSpeaking(seq);
      }, 450);
    }
  };

  const answer = (text: string, emotion?: string) => {
    pushMsg({ role: "ai", text, accent: STATE_COLORS.speaking.accent });
    floatConversation(lastUserRef.current, text, "speaking");
    startAnswerSpeech(text, undefined, emotion);
  };

  const answerWithData = (
    text: string,
    m: Partial<Omit<Message, "id" | "text" | "role">> = {},
    spoken?: string,
    emotion?: string
  ) => {
    pushMsg({ role: "ai", text, accent: STATE_COLORS.speaking.accent, ...m });
    floatConversation(lastUserRef.current, text, "speaking");
    startAnswerSpeech(text, spoken, emotion);
  };

  /* ---------------- research flow ---------------- */

  const researchSeqRef = useRef(0);

  const startResearch = async (raw: string, lang: Lang, followUp = false, silent = false, mode: ResearchMode = "search"): Promise<ResearchResult | null> => {
    if (busyRef.current && !silent) return null;
    busyRef.current = true;
    const seq = ++researchSeqRef.current;
    setResearchView("research");
    setResult(null);
    setImages([]);
    setImageLinks([]);
    setImageQuery("");
    setImagesLoading(true);
    setStackTab("research");
    setLogs([]);
    setResearchActive(true);
    setResearchOpen(true);
    setDataOpen(false);
    if (!silent) setPhaseBoth("researching");

    const onLog = (text: string, kind: LogEntry["kind"] = "step") => {
      if (seq !== researchSeqRef.current) return;
      setLogs((prev) => [...prev, { time: now(), text, kind }]);
    };
    onLog(lang === "en" ? `AI understood: ${raw}` : `AI 已理解：${raw}`);

    const res = await researchTopic({
      text: raw,
      lang,
      settings,
      followUp,
      mode,
      isCurrent: () => seq === researchSeqRef.current,
      onLog,
    });

    if (seq !== researchSeqRef.current) return null;
    setResearchActive(false);
    busyRef.current = false;
    /* release any request that arrived mid-research (no-provider busy window) */
    const next = pendingRef.current.shift();
    if (next) send(next);

    if (!res) {
      onLog(lang === "en" ? "Research failed." : "研究失败。", "error");
      if (!silent) {
        answer(
          lang === "en"
            ? "Looks like the search isn't responding right now. Want me to try again?"
            : "搜索服务暂时没有响应。要我再试一次吗？"
        );
      }
      return null;
    }

    lastResearchRef.current = res;
    setResult(res);
    onLog(lang === "en" ? "Research complete." : "研究完成。", "done");
    /* keep the Research tab in front: AI summary first, live process above,
       source links in their own tab; images still populate asynchronously */
    setStackTab("research");
    const topicText = loc(res.topic, lang);
    setImageQuery(topicText);
    searchImages(
      topicText,
      res.sources.map((s) => s.url).filter((u): u is string => !!u),
      { settings }
    )
      .then(({ images: imgs, links }) => {
        if (seq !== researchSeqRef.current) return;
        setImages(imgs);
        setImageLinks(links);
        setImagesLoading(false);
      })
      .catch(() => {
        if (seq !== researchSeqRef.current) return;
        setImages([]);
        setImageLinks([]);
        setImagesLoading(false);
      });
    if (!silent) {
      /* the chat text and the spoken words are the same response (§33) */
      answerWithData(loc(res.answer, lang), {
        stats: res.stats,
        sources: res.sources,
      });
    }
    return res;
  };

  const showComparison = (lang: Lang, raw = "") => {
    if (!result) {
      answer(needsResearchReply(lang));
      return;
    }
    const r = result;
    /* pie/donut request -> render the sources as a percentage donut */
    const wantDonut = /pie|donut|饼图|占比|比例|percentage|percent/i.test(raw);
    const chart: ChartData = wantDonut
      ? {
          kind: "donut",
          title: r.chart.title,
          donut: r.sources.map((s, i) => ({
            label: { en: `${i + 1}. ${s.domain}`, zh: `${i + 1}. ${s.domain}` },
            value: Math.max(1, Math.round((100 * (r.sources.length - i)) / r.sources.length)),
          })),
        }
      : r.chart;
    setChart(chart);
    setDataOpen(true);
    setPhaseBoth("thinking");
    later(() => {
      const text =
        lang === "en"
          ? `Here's the comparison across ${chart.bars?.length ?? chart.points?.length ?? chart.donut?.length ?? 4} data points, rendered from the research on the right.`
          : `这是基于右侧研究的对比图表，涵盖 ${chart.bars?.length ?? chart.points?.length ?? chart.donut?.length ?? 4} 个数据点。`;
      answerWithData(text, { stats: r.stats });
    }, 1100);
  };

  const summarize = (lang: Lang) => {
    if (!result) {
      answer(needsResearchReply(lang));
      return;
    }
    setResearchView("research");
    setResearchOpen(true);
    setStackTab("research");
    const r = result;
    answerWithData(loc(r.summary, lang), { stats: r.stats });
  };

  const showSources = (lang: Lang) => {
    if (!result) {
      answer(needsResearchReply(lang));
      return;
    }
    setResearchView("links");
    setResearchOpen(true);
    setStackTab("research");
    const r = result;
    answerWithData(
      lang === "en" ? "Here are the sources behind the synthesis." : "这是综合背后的来源。",
      { sources: r.sources }
    );
  };

  const closeResearch = (lang: Lang) => {
    clearTimers();
    setResearchActive(false);
    setResearchOpen(false);
    setDataOpen(false);
    if (result) {
      const r = result;
      later(() => {
        answerWithData(
          lang === "en" ? "Research closed. The findings are still pinned in the last message." : "研究已关闭。发现仍保留在上一条消息中。",
          { stats: r.stats }
        );
      }, 600);
    }
    setResult(null);
    setLogs([]);
  };

  /* ---------------- send ---------------- */

  const names: Names = { assistant: settings.assistantName || "ROOKI", master: settings.masterName || "you" };

  const stopAll = (lang: Lang, reply?: string) => {
    clearTimers();
    clearCap();
    cancelActiveGoal();
    cancelSpeech();
    sttPendingRef.current = false;
    turnSeqRef.current++;
    researchSeqRef.current++;
    busyRef.current = false;
    turnRef.current = false;
    pendingRef.current = []; /* "stop" drops deferred work too */
    setResearchActive(false);
    setPhaseBoth("idle");
    if (reply === "") return; /* silent stop from the stop button */
    answer(reply ?? (lang === "zh" ? "好，停下来了。" : "Okay, stopping."));
  };

  const stopRunningTask = () => {
    if (goalRef.current) {
      cancelGoal(goalRef.current);
      goalRef.current = null;
    }
    stopInteraction();
    window.dispatchEvent(new CustomEvent("rooki-media", { detail: { action: "pause" } }));
    stopAll(langRef.current, "");
  };
  stopTaskRef.current = stopRunningTask;

  useEffect(() => {
    const off = window.rookiDesktop?.onStopTask?.(() => stopTaskRef.current());
    return () => {
      off?.();
    };
  }, []);

  const doChat = async (raw: string, lang: Lang, replyLang: ReplyLang = lang) => {
    if (!anyProviderConfigured(settings)) {
      answer(
        replyLang === "zh"
          ? "我现在没接模型，聊不了——去设置里填 API Key 就能正常对话了。"
          : "I'm not connected to a model right now, so I can't really chat - connect your own local model server or add an API key in Settings and I'll actually answer."
      );
      return;
    }
    /* compact memory map — never send raw memory or history to the LLM */
    const mem = compactMemory(retrieveContext(raw, settings));
    const system =
      characterPrompt(names.assistant, names.master) +
      `\nAnswer in ${langName(replyLang)} as a real close friend - you choose the words, mood and length from the situation. ` +
      (mem ? `Context:\n${mem}` : "");
    const res = await llmChatResult(settings, system, raw, {
      purpose: "chat",
      maxTokens: 300,
      temperature: 0.6,
    });
    if (res.ok) answer(res.text);
    else answer(llmDownMsg(lang, res.error));
  };

  /* media handling — plays in widget only, no external redirects */
  const performOpen = (kind: "youtube" | "music", query: string, lang: Lang) => {
    const q = query.trim();
    rememberContent(settings, kind === "youtube" ? "video" : "music", "", q, q);
    return { query: q, kind: (kind === "youtube" ? "video" : "music") as "video" | "music" };
  };

  const openMedia = async (kind: "youtube" | "music", raw: string, lang: Lang, reply?: string) => {
    const q = openPayload(raw) || raw;
    const track = await (kind === "music" ? youtubeMusicSearch(q) : youtubeVideoSearch(q));
    if (!track?.videoId) {
      answer(lang === "en" ? `I couldn't find "${q}" to play - try the exact song name.` : `找不到「${q}」可以播放，换个准确点的名字试试。`);
      return;
    }
    performOpen(kind, q, lang);
    const item: MediaItem = {
      query: q,
      kind: kind === "music" ? "music" : "video",
      action: "playing",
      track,
      embedUrl: `https://www.youtube.com/embed/${track.videoId}?autoplay=1&enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`,
    };
    setMedia(item);
    mediaPlayingRef.current = true;
    setMediaOpen(true);
    setDataOpen(true);
    answer(reply ?? openReply(kind, track.title || q, lang));
  };

  const openGeneric = (query: string, lang: Lang, reply?: string) => {
    // Play media in widget instead of opening external pages
    const q = query.trim();
    if (/video|youtube/i.test(q) && !/music|song|audio|podcast/i.test(q)) {
      openMedia("youtube", q, lang, reply);
    } else {
      openMedia("music", q, lang, reply);
    }
  };

  const doRemember = (raw: string, lang: Lang) => {
    const payload = rememberPayload(raw) || raw.trim();
    if (!payload) {
      answer(lang === "en" ? "Tell me what to remember, e.g. \"Remember that I like jazz.\"" : "请告诉我需要记住什么，例如「记住我喜欢爵士乐」。");
      return;
    }
    const upd = detectIdentityUpdate(raw) ?? detectIdentityUpdate(payload);
    if (upd?.masterName) {
      const next = { ...settings, masterName: upd.masterName };
      setSettings(next);
      saveSettings(next);
      answer(rememberedReply(upd.masterName, lang));
      return;
    }
    if (upd?.nickname) {
      saveNickname(upd.nickname);
      answer(rememberedReply(upd.nickname, lang));
      return;
    }
    const res = storeSmartMemory(payload, { explicit: true });
    if (!res) {
      answer(lang === "en" ? "I won't save that — it looks like a secret." : "这看起来是密码或密钥，我不会保存。");
      return;
    }
    answer(rememberedReply(payload, lang));
  };

  const doRecall = (raw: string, lang: Lang) => {
    const items = memoryRecall(raw).map((m) => ({ kind: m.kind, text: m.text }));
    answer(recallReply(items, lang));
  };

  const doMap = async (raw: string, lang: Lang) => {
    const q = mapPayload(raw) || raw;
    setMapOpen(true);
    const { searchLocation } = await import("./location");
    const res = await searchLocation(q).catch(() => []);
    if (!res.length) {
      answer(lang === "zh" ? `找不到「${q}」这个地方。` : `I couldn't find "${q}" on the map.`);
      return;
    }
    let org: { latitude: number; longitude: number } | null = null;
    try {
      const pos = await (await import("./location")).getDeviceLocation();
      org = { latitude: pos.latitude, longitude: pos.longitude };
    } catch {}
    window.dispatchEvent(
      new CustomEvent("rooki-map-locate", {
        detail: {
          query: q,
          results: res.slice(0, 5).map((r) => ({
            name: r.name, city: r.city, region: r.region, country: r.country,
            latitude: r.latitude, longitude: r.longitude,
          })),
          origin: org,
        },
      })
    );
    answer(
      lang === "zh"
        ? `在地图上标出了「${res[0].name.split(",")[0]}」。`
        : `Marked ${res[0].name.split(",")[0]} on the map.`
    );
  };

  const fallbackSend = (raw: string, lang: Lang) => {
    const intent = detectIntent(raw);
    if (intent === "chat") {
      /* reference-style follow-ups reuse stored context */
      const ref = refAction(raw);
      if (ref) {
        if (ref.kind === "research") {
          startResearch(ref.query, lang, true);
          return;
        }
        openMedia(ref.kind === "music" ? "music" : "youtube", ref.query, lang);
        return;
      }
      if (researchFollowUp(raw) && lastResearchResult()) {
        startResearch(raw, lang, true);
        return;
      }
    }
    switch (intent) {
      case "research":
        startResearch(raw, lang);
        break;
      case "compare":
        showComparison(lang, raw);
        break;
      case "summarize":
        summarize(lang);
        break;
      case "sources":
        showSources(lang);
        break;
      case "closeResearch":
        closeResearch(lang);
        break;
      case "youtube":
        openMedia("youtube", raw, lang);
        break;
      case "music":
        openMedia("music", raw, lang);
        break;
      case "remember":
        doRemember(raw, lang);
        break;
      case "recall":
        doRecall(raw, lang);
        break;
      case "whoami":
        answer(whoAmIReply(names, lang));
        break;
      case "map":
        doMap(raw, lang);
        break;
      default:
        doChat(raw, lang, replyLangRef.current);
    }
  };

  /* honest LLM-unavailable message — never pretend to understand */
  const llmDownMsg = (lang: Lang, err?: LlmError): string => {
    const base = lang === "zh" ? "我现在连不上 AI 大脑。" : "I can't reach my AI brain right now.";
    const detail = err
      ? lang === "zh"
        ? `原因：${err.message}`
        : `Reason: ${err.message}`
      : "";
    const hint = lang === "zh" ? "请到设置里检查模型连接。" : "Check the connection in Settings.";
    return detail ? `${base} ${detail} ${hint}` : `${base} ${hint}`;
  };

  /* AI path: one orchestrator — understand → execute plan → synthesize.
     runTurn does the routing via the capability registry; the app is the
     executor (deps). Deterministic fallback only when the LLM is absent. */
  const showDiagram = (data: DiagramView) => {
    setDiagram(data);
    setDiagramOpen(true);
    setDataOpen(false);
    /* right-side panel shows the reference image the AI chose */
    if (data.reference?.url) {
      window.dispatchEvent(
        new CustomEvent("rooki-images", {
          detail: { action: "set", images: [data.reference], links: [], query: `${data.subject} reference` },
        })
      );
    }
  };

  const aiTurn = async (raw: string, lang: Lang, seq: number, replyLang: ReplyLang = lang) => {
    const t0 = performance.now();
    const deps = {
      lang,
      replyLang,
      settings,
      paintDiagram: paintDiagramViaAgent,
      performOpen: (kind: "youtube" | "music", q: string, l: Lang) => performOpen(kind, q, l),
      startResearch: (r: string, l: Lang, followUp: boolean, silent: boolean, mode?: ResearchMode) => startResearch(r, l, followUp, silent, mode),
      stopAll: (l: Lang) => stopAll(l),
      userText: raw,
      onTool: toolEvent,
      onNameChange: (name: string) => {
        const next = { ...settings, masterName: name };
        setSettings(next);
        saveSettings(next);
      },
    };
    const outcome = await runTurn(raw, settings, lang, names, deps, replyLang);
    if (seq !== turnSeqRef.current) return; /* cancelled by stop/new turn */
    if ("error" in outcome) {
      logDebug("error", `turn failed (${Math.round(outcome.decisionMs)}ms)`, outcome.error);
      answer(llmDownMsg(lang, outcome.error), "neutral");
      const tr: TurnTrace = {
        input: raw,
        asr: asrRef.current,
        mode: "llm_error",
        goal: "",
        capability: "",
        plan: "",
        ok: 0,
        fail: 0,
        unsupported: 0,
        verified: 0,
        memoryHits: 0,
        memorySaved: null,
        tokens: 0,
        decisionMs: outcome.decisionMs,
        planMs: 0,
        synthMs: 0,
        totalMs: Math.round(performance.now() - t0),
        when: new Date().toLocaleTimeString(),
        followUp: outcome.context?.isFollowUp ? `YES (${outcome.context.confidence})` : "NO",
        refs: outcome.context?.references.join(", ") ?? "",
        contextReset: outcome.context?.shouldReset ? `YES — ${outcome.context.reason}` : "NO",
      };
      setTrace((prev) => [...prev.slice(-19), tr]);
      asrRef.current = 0;
      return;
    }
    const { kind, decision, runs, response, memoryHits, memorySaved, decisionMs, planMs, synthMs, context } = outcome;
    const emo = decision.emotion.state;
    logDebug(
      "turn",
      `${kind} · ${decision.mode}${runs.length ? " · " + runs.map((r) => `${r.tool}:${r.ok ? "ok" : "fail"}`).join(" ") : ""} (${Math.round(performance.now() - t0)}ms)`,
      `${decision.goal || decision.interpreted_input || ""}${response ? " | " + response.slice(0, 300) : ""}`
    );
    const lastUsage = LLM_TRACE[LLM_TRACE.length - 1];
    const tokens = lastUsage ? lastUsage.in + lastUsage.out : 0;

    /* chart request -> store the built chart and open the Data panel */
    const chartRun = runs.find((r) => r.tool === "chart.build");
    if (chartRun?.ok && chartRun.data) {
      setChart(chartRun.data as ChartData);
      setDiagramOpen(false);
      setDataOpen(true);
    }

    /* music/video request -> show the widget on the left */
    /* media widget -> open the data panel */
    const mediaRun = runs.find((r) => r.tool === "music.play" || r.tool === "video.play");
    if (mediaRun?.ok && mediaRun.data) {
      setMedia(mediaRun.data as MediaItem);
      mediaPlayingRef.current = true;
      setDiagramOpen(false);
      setMediaOpen(true);
      setDataOpen(true);
    }

    /* diagram request -> left panel shows the painted diagram, right shows its reference */
    const diagramRun = runs.find((r) => r.tool === "diagram.build");
    if (diagramRun?.ok && diagramRun.data) showDiagram(diagramRun.data as DiagramView);

    /* ROOKI-created tasks are followed until completion */
    for (const r of runs) {
      if (r.tool === "scheduler.create" && r.ok && r.data && typeof r.data === "object") {
        const d = r.data as { id?: unknown; title?: unknown };
        if (typeof d.id === "string") followTask(d.id, typeof d.title === "string" ? d.title : undefined);
      }
    }

    /* attach research sources/stats to the message when this turn researched */
    let extra: Partial<Omit<Message, "id" | "text" | "role">> = {};
    if (runs.some((r) => r.tool === "web.search" || r.tool === "web.followup")) {
      const r = lastResearchRef.current;
      if (r) extra = { stats: r.stats, sources: r.sources };
    }

    if (kind === "reply") {
      if (response.trim()) answer(response, emo);
      else {
        /* LLM returned nothing usable — deterministic engine takes over
           (never surfaces the generic clarify line) */
        fallbackSend(raw, lang);
      }
    }
    else if (kind === "clarify") answer(response, emo);
    else if (kind === "confirm") answer(response, emo);
    else {
      const drawnRoute =
        !response.trim() &&
        runs.some((r) => r.tool === "location.manage" && r.ok && (r.data as { kind?: string } | null)?.kind === "route");
      if (!drawnRoute) answerWithData(response, extra, response, emo);
    }

    /* Mark-LI-style session journal: meaningful turns only */
    if (runs.length || decision.mode === "research") {
      const note = decision.goal || decision.interpreted_input || raw;
      sessionNotesRef.current = [...sessionNotesRef.current.slice(-5), note.slice(0, 80)];
    }

    /* ---- working memory + thread tracking ---- */
    const entities = decision.entities ?? [];
    const topic = decision.goal || decision.interpreted_input || raw.slice(0, 40);
    if (topic) {
      findOrCreateThread(topic, entities);
      updateWorkingMemory({
        activeTopic: topic,
        activeEntities: entities.slice(0, 5),
        activeTask: decision.mode || null,
        currentGoal: decision.goal || null,
      });
    }

    const tr: TurnTrace = {
      input: raw,
      asr: asrRef.current,
      mode: decision.mode,
      goal: decision.goal,
      capability: decision.capability ?? "",
      plan: runs.map((r) => r.tool).join(", "),
      ok: runs.filter((r) => r.ok).length,
      fail: runs.filter((r) => !r.ok && !r.unsupported).length,
      unsupported: runs.filter((r) => r.unsupported).length,
      verified: runs.filter((r) => r.verified).length,
      memoryHits,
      memorySaved: memorySaved ?? null,
      tokens,
      decisionMs,
      planMs,
      synthMs,
      totalMs: Math.round(performance.now() - t0),
      when: new Date().toLocaleTimeString(),
      followUp: context?.isFollowUp ? `YES (${context.confidence})` : "NO",
      refs: context?.references.join(", ") ?? "",
      contextReset: context?.shouldReset ? `YES — ${context.reason}` : "NO",
      interpreted: decision.interpreted_input,
      interpConf: decision.interpretation_confidence,
      cognitive: {
        intent: decision.mode,
        goal: decision.goal,
        memoryNeeded: memoryHits > 0,
        memoriesRetrieved: memoryHits,
        memoriesExcluded: 0,
        researchNeeded: runs.some((r) => r.tool === "web.search" || r.tool === "web.followup"),
        toolNeeded: runs.length > 0,
        selectedTool: runs.map((r) => r.tool).join(", ") || undefined,
        plan: runs.map((r) => r.tool).join(", "),
        result: runs.every((r) => r.ok) ? "ok" : runs.some((r) => r.ok) ? "partial" : "failed",
        finalResponse: response,
        memoryUpdate: memorySaved ?? undefined,
      },
    };
    setTrace((prev) => [...prev.slice(-19), tr]);
    asrRef.current = 0;
  };

  /* ---------------- low-level binds (always-on, never wait for the LLM) ----------------
     Volume / brightness / media transport / blunt stop answer instantly even while
     another turn is mid-flight (researching, thinking, speaking). Music keeps
     playing and a command still lands — that's the multi-task contract. */

  const makeDeps = (raw: string, lang: Lang): ToolDeps => ({
    lang,
    replyLang: replyLangRef.current,
    settings,
    paintDiagram: paintDiagramViaAgent,
    performOpen: (kind, q, l) => performOpen(kind, q, l),
    startResearch: (r, l, followUp, silent, mode) => startResearch(r, l, followUp, silent, mode),
    stopAll: (l) => stopAll(l),
    userText: raw,
    onTool: toolEvent,
    onNameChange: (name) => {
      const next = { ...settings, masterName: name };
      setSettings(next);
      saveSettings(next);
    },
  });

  /* a fast-bind confirmation: chat bubble + queued voice (joins the native
     queue — never cuts the in-flight answer), phase state untouched */
  const quickReply = (text: string) => {
    pushMsg({ role: "ai", text, accent: STATE_COLORS.speaking.accent });
    floatConversation(lastUserRef.current, text, "speaking");
    if (speakOn) {
      resetRecord(); /* don't mix own confirmation into the next user utterance */
      speakQueued(text, replyLangRef.current, () => resetRecord());
    }
  };

  /* read the percent the device actually reported (never guess from other numbers) */
  const readPct = (r: ToolResult, key: "volume" | "brightness"): number | null => {
    if (!r.ok || !r.data || typeof r.data !== "object") return null;
    const raw = (r.data as Record<string, unknown>)[key];
    if (raw === undefined || raw === null || raw === "") return null;
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null;
  };

  /* iterative goal loop plumbing: real screen reads, real tool actions, model decisions */
  const makeGoalIO = (raw: string, lang: Lang) => {
    const deps = () => makeDeps(raw, lang);
    return {
      onEvent: (text: string) => pushMsg({ role: "ai", text }),
      observe: async (): Promise<GoalObservation> => {
        const r = await executeTool(toolByName("screen.look") as ToolDef, { image: false }, deps());
        if (!r.ok) return { activeWindow: "", text: "", elements: [] };
        const d = (r.data ?? {}) as {
          activeWindow?: string;
          text?: string;
          elements?: { name?: string; type?: string; x?: number; y?: number }[];
        };
        const els = Array.isArray(d.elements) ? d.elements : [];
        const elText = els.map((e) => e.name).filter(Boolean).slice(0, 140).join(" | ");
        const ocrText = typeof d.text === "string" ? d.text.trim() : "";
        const seenText = [elText, ocrText].filter(Boolean).join(" | ");
        logDebug(
          "screen",
          `observe active="${String(d.activeWindow ?? "")}" els=${els.length} ocr=${ocrText.length}`,
          seenText
        );
        return {
          activeWindow: String(d.activeWindow ?? ""),
          text: seenText,
          elements: els,
        };
      },
      act: async (action: GoalAction) => {
        const t = toolByName(action.tool);
        if (!t) return { ok: false, error: `unknown tool: ${action.tool}` };
        const r = await executeTool(t, action.args, deps());
        return { ok: r.ok, summary: r.summary, error: r.error };
      },
      decide: (ctx: {
        goal: string;
        kind: GoalKind;
        obs: GoalObservation;
        history: GoalStep[];
        choice?: string;
        task?: GoalTaskContext;
      }) => decideGoal(settings, ctx.goal, ctx.kind, ctx.obs, ctx.history, ctx.choice, ctx.task),
    };
  };

  const handleGoalOutcome = (out: GoalOutcome, lang: Lang) => {
    logDebug(
      "goal",
      `outcome ${out.status}${"steps" in out ? ` (${out.steps} steps)` : ""}`,
      "summary" in out ? out.summary : "reason" in out ? out.reason : out.question
    );
    if (out.status === "needs-confirm") {
      quickReply(
        lang === "zh"
          ? `\u9700\u8981\u4f60\u786e\u8ba4\uff1a${out.reason}\u3002\u8981\u7ee7\u7eed\u5417\uff1f`
          : `I need your confirmation before this step: ${out.reason}. Should I go ahead?`
      );
      return;
    }
    if (out.status === "needs-input") {
      const opts = out.options.length
        ? " " + out.options.map((o, i) => `${String.fromCharCode(65 + i)}: ${o}`).join(", ") + "."
        : "";
      quickReply(`${out.question}${opts}`);
      return;
    }
    if ((out.status === "failed" || out.status === "stopped") && out.question) {
      /* keep the paused session so the user's guidance resumes this task */
      window.rookiDesktop?.notify({ text: out.question });
      quickReply(out.question);
      return;
    }
    goalRef.current = null;
    const finalLine =
      out.status === "done"
        ? out.summary
        : out.status === "cancelled"
          ? lang === "zh" ? "\u5df2\u505c\u6b62\u3002" : "Stopped."
          : out.status === "failed"
            ? `I couldn't finish it: ${out.summary}`
            : out.summary;
    window.rookiDesktop?.notify({ text: out.status === "done" ? `Task completed: ${finalLine}` : finalLine });
    quickReply(finalLine);
  };

  const matchFastCommand = (raw: string, lang: Lang): { run: () => Promise<void> } | null => {
    const t = raw.trim().toLowerCase();
    const zh = lang === "zh";
    const deps = () => makeDeps(raw, lang);
    const act = async (
      name: string,
      args: Record<string, unknown>,
      ok: string,
      bad: string
    ) => {
      const r = await executeTool(toolByName(name) as ToolDef, args, deps());
      quickReply(r.ok ? ok : bad);
    };

    /* blunt stop — wins over any ongoing turn */
    if (/\b(stop|stop all|shut ?up|quit)\b|停下|停止|别说了|闭嘴|住口|安静/.test(t)) {
      return {
        run: async () => {
          if (goalRef.current) {
            cancelGoal(goalRef.current);
            goalRef.current = null;
          }
          stopInteraction();
          window.dispatchEvent(new CustomEvent("rooki-media", { detail: { action: "pause" } }));
          stopAll(lang);
        },
      };
    }

    /* offline fallback only: with a configured model the AI itself decides
       every greeting/small-talk reply from the situation and character */
    if (
      !anyProviderConfigured(settings) &&
      /^(?:hi|hello|hey|yo|good\s+(?:morning|afternoon|evening)|how\s+are\s+you|how(?:'s|\s+is)\s+it\s+going|how(?:'s|\s+is)\s+your\s+day(?:\s+going)?|what(?:'s|\s+is)\s+up|thanks|thank\s+you|你好|嗨|在吗|你好吗|今天怎么样)[\s!.?]*$/i.test(
        t
      )
    ) {
      return {
        run: async () => {
          stopInteraction();
          quickReply(chatReply(raw, lang, names));
        },
      };
    }

    /* identity + recall are answered from the shared memory store, never from
       whichever model happens to be active */
    const nameAsk =
      /\b(?:who am i|what(?:'s| is) my name|do you (?:remember|know) my name|do you remember me|(?:do )?you (?:remember|know) my name)\b|我(?:叫|是)什么|我是谁|我的名字(?:是什么)?|你(?:还)?记得我叫/i;
    if (
      nameAsk.test(t) &&
      !/(?:my name is|my name's|call me|叫我|我的名字(?:是|叫))/i.test(t)
    ) {
      return { run: async () => quickReply(whoAmIReply(names, lang)) };
    }
    const recallAsk =
      /^(?:hey\s+\w+[,\s]+)?(?:do you (?:remember|know|recall)|can you remember|what do you (?:remember|know) about|what did i (?:tell|say to) you|recall)\b/i;
    if (recallAsk.test(raw.trim())) {
      const items = memoryRecall(raw).map((m) => ({ kind: m.kind, text: m.text }));
      if (items.length) return { run: async () => quickReply(recallReply(items, lang)) }; // fallback stays English for Tamil
    }

    /* pending goal safety gate: explicit yes/no before purchase or delete */
    if (goalRef.current?.pending) {
      const session = goalRef.current;
      if (isGoalConfirm(raw)) {
        return {
          run: async () => {
            const out = await runGoal(session, makeGoalIO(raw, lang), { confirmPending: true });
            rememberGoalState(session, out.status);
            handleGoalOutcome(out, lang);
          },
        };
      }
      if (isGoalCancel(raw)) {
        return {
          run: async () => {
            cancelGoal(session);
            goalRef.current = null;
            rememberGoalState(session, "cancelled");
            quickReply(zh ? "\u5df2\u53d6\u6d88\u3002" : "Cancelled.");
          },
        };
      }
    }

    /* the goal asked the user a question: only an answer resumes it; any
       fresh unrelated message abandons the paused goal instead of looping */
    if (goalRef.current?.asked) {
      const session = goalRef.current;
      if (/^(?:cancel|stop|abort|never\s*mind|forget\s+it)\b/i.test(t)) {
        return {
          run: async () => {
            cancelGoal(session);
            goalRef.current = null;
            rememberGoalState(session, "cancelled");
            quickReply(zh ? "\u5df2\u53d6\u6d88\u3002" : "Cancelled.");
          },
        };
      }
      if (isTaskAnswer(raw, session.asked)) {
        return {
          run: async () => {
            const out = await runGoal(session, makeGoalIO(raw, lang), { answer: raw });
            rememberGoalState(session, out.status);
            handleGoalOutcome(out, lang);
          },
        };
      }
      cancelGoal(session);
      goalRef.current = null;
      rememberGoalState(session, "cancelled");
    }

    /* goal-driven computer use, drawing and ordering */
    const goalCmd = parseGoalCommand(raw);
    if (goalCmd) {
      return {
        run: async () => {
          const io = makeGoalIO(raw, lang);
          if (goalCmd.kind === "draw") {
            const r = await executeTool(toolByName("diagram.build") as ToolDef, { subject: goalCmd.goal }, makeDeps(raw, lang));
            if (r.ok && r.data) {
              showDiagram(r.data as DiagramView);
              quickReply(r.summary || `Drew ${goalCmd.goal}.`);
            } else {
              quickReply(r.error ? `Couldn't draw that: ${r.error}` : "Couldn't draw that.");
            }
            return;
          }
          const session: GoalSession = {
            goal: goalCmd.goal,
            kind: goalCmd.kind,
            history: [],
            pending: null,
            cancelled: false,
            series: initGoalSeries(goalCmd.goal),
          };
          goalRef.current = session;
          const intro =
            goalCmd.kind === "order"
              ? `Starting on ${goalCmd.goal}. I'll stop for your confirmation before buying.`
              : `Working on it: ${goalCmd.goal}.`;
          pushMsg({ role: "ai", text: intro });
          const out = await runGoal(session, io);
          rememberGoalState(session, out.status);
          handleGoalOutcome(out, lang);
        },
      };
    }

    /* interface control: switch tabs / open / close panels */
    const uiCmd = parseUiPhrase(raw);
    if (uiCmd) {
      return {
        run: async () => {
          const r = await executeTool(
            toolByName("ui.control") as ToolDef,
            {
              action: uiCmd.action,
              target: uiCmd.target,
              ...(uiCmd.view ? { view: uiCmd.view } : {}),
              ...(uiCmd.size ? { size: uiCmd.size } : {}),
            },
            deps()
          );
          quickReply(r.summary || r.error || (r.ok ? "Done." : "Couldn't do that."));
        },
      };
    }

    /* image requests: show images of X, or images for the current result */
    const imgCmd = parseImagePhrase(raw);
    if (imgCmd) {
      return {
        run: async () => {
          const r = await executeTool(
            toolByName("images.search") as ToolDef,
            {
              ...(imgCmd.query ? { query: imgCmd.query } : {}),
              ...(imgCmd.fromWebsite ? { websiteOnly: true } : {}),
            },
            deps()
          );
          quickReply(r.summary || r.error || (r.ok ? "Done." : "Couldn't find images."));
        },
      };
    }

    /* mouse/screen control fast bind: move/click/scroll/drag says what it means */
    const curCmd = parseCursorPhrase(raw);
    if (curCmd) {
      return {
        run: async () => {
          const r = await executeTool(toolByName(curCmd.tool) as ToolDef, curCmd.args, deps());
          quickReply(r.summary || r.error || (r.ok ? "Done." : "I couldn't do that."));
        },
      };
    }

    /* system files/folders: list/read/search/drives */
    const fileCmd = parseFilePhrase(raw);
    if (fileCmd) {
      return {
        run: async () => {
          const r = await executeTool(toolByName(fileCmd.tool) as ToolDef, fileCmd.args, deps());
          quickReply(r.summary || r.error || (r.ok ? "Done." : "I couldn't do that."));
        },
      };
    }

    /* web apps and sites: "open google map in chrome", "open youtube" */
    const webCmd = parseBrowserPhrase(raw);
    if (webCmd) {
      return {
        run: async () => {
          const r = await executeTool(
            toolByName("browser.navigate") as ToolDef,
            { url: webCmd.url, ...(webCmd.browser ? { browser: webCmd.browser } : {}) },
            deps()
          );
          quickReply(
            r.ok
              ? webCmd.browser
                ? `Opened ${webCmd.browser} at ${webCmd.url}.`
                : `Opened ${webCmd.url}.`
              : r.error || "Couldn't open that site."
          );
        },
      };
    }

    /* desktop app control: open/close/focus/list apps */
    const appCmd = parseAppPhrase(raw);
    if (appCmd) {
      return {
        run: async () => {
          const r = await executeTool(toolByName(appCmd.tool) as ToolDef, appCmd.args, deps());
          const okMsg =
            appCmd.tool === "app.list"
              ? r.summary || "Here are the open apps."
              : appCmd.tool === "app.close"
                ? zh
                  ? `已关闭 ${appCmd.args.name}。`
                  : `Closed ${appCmd.args.name}.`
                : appCmd.tool === "app.focus"
                  ? zh
                    ? `已切换到 ${appCmd.args.name}。`
                    : `Switched to ${appCmd.args.name}.`
                  : zh
                    ? `已打开 ${appCmd.args.name}。`
                    : `Opened ${appCmd.args.name}.`;
          quickReply(r.ok ? okMsg : r.error || r.summary || "Couldn't control that app.");
        },
      };
    }

    /* direct directions: live/placed route drawn on the map - the map is the answer,
       no speech or chat text on success */
    const routeReq = parseRouteRequest(raw);
    if (routeReq) {
      return {
        run: async () => {
          const r = await executeTool(
            toolByName("location.manage") as ToolDef,
            { action: "route", query: routeReq.to, origin: routeReq.from },
            deps()
          );
          if (!r.ok) quickReply(r.error || `I couldn't find "${routeReq.to}" on the map.`);
        },
      };
    }

    /* self location: "where am I", "locate me", "show my location" -
       open the map on the real device position and read the structured address */
    if (isSelfLocateRequest(raw)) {
      return {
        run: async () => {
          const r = await executeTool(toolByName("location.here") as ToolDef, {}, deps());
          if (!r.ok) {
            quickReply(r.error || "I couldn't determine your current location.");
            return;
          }
          const d = (r.data ?? {}) as { address?: string; approximate?: boolean };
          const addr = d.address || "your current location";
          quickReply(d.approximate ? `Approximate location: ${addr}.` : `You're at ${addr}.`);
        },
      };
    }

    /* direct locate: "locate X", "where is X", "show X on the map", "I'm in X" -
       geocode and open the map now, no LLM/research wait */
    const locateQuery = parseLocatePhrase(raw);
    if (locateQuery) {
      return {
        run: async () => {
          const r = await executeTool(toolByName("map.locate") as ToolDef, { query: locateQuery }, deps());
          quickReply(r.ok ? r.summary || `Located ${locateQuery}.` : r.error || `I couldn't find "${locateQuery}" on the map.`);
        },
      };
    }

    /* queue commands: append next track without touching current playback */
    const queueQuery = parseQueuePhrase(raw);
    if (queueQuery) {
      return {
        run: async () => {
          const r = await executeTool(toolByName("music.queue") as ToolDef, { query: queueQuery }, deps());
          quickReply(r.ok ? r.summary || `Queued "${queueQuery}" next.` : r.error || `Couldn't queue "${queueQuery}".`);
        },
      };
    }

    /* play / change the track by name: replace current playback with the named song */
    const playReq =
      parsePlayMediaPhrase(raw) ??
      (() => {
        const q = parseChangeSongPhrase(raw);
        return q ? { query: q, kind: (/\bvideo\b/i.test(raw) ? "video" : "music") as "video" | "music" } : null;
      })();
    if (playReq && !/\b(?:and|then|while|after)\b/i.test(raw)) {
      return {
        run: async () => {
          const name = playReq.kind === "video" ? "video.play" : "music.play";
          const r = await executeTool(toolByName(name) as ToolDef, { query: playReq.query }, deps());
          if (r.ok && r.data) {
            setMedia(r.data as MediaItem);
            mediaPlayingRef.current = true;
            setDiagramOpen(false);
            setMediaOpen(true);
            setDataOpen(true);
          }
          quickReply(
            r.ok
              ? r.summary || `Playing "${playReq.query}".`
              : r.error || `Couldn't play "${playReq.query}".`
          );
        },
      };
    }

    /* image-editing context ("brightness of the image") is NOT the display */
    if (/image|photo|picture|pic|图片|照片|海报|图像/.test(t)) return null;

    /* window-state commands — minimized card vs full */
    if (/(?:minimize|shrink|hide)\s+(?:yourself|your\s*window|the\s*window)\b|go\s+floating\b|悬浮|迷你模式|躲起来/.test(t)) {
      return {
        run: async () => {
          window.rookiDesktop?.windowMode("minimized");
          quickReply(zh ? "好的，已最小化。" : "Got it — minimized to the card.");
        },
      };
    }
    if (/\b(?:maximize|show|restore)\s+(?:yourself|your\s*window|the\s*window)\b|\bcome\s*back\b|回到主窗口|显示自己|恢复窗口/.test(t)) {
      return {
        run: async () => {
          window.rookiDesktop?.windowMode("full");
          quickReply(zh ? "回来了，主窗口已恢复。" : "Back — full window restored.");
        },
      };
    }

    const target: "volume" | "brightness" | null =
      /\bvolume\b|\baudio (?:level|volume)\b|\bsound (?:level|volume)\b|\bsystem (?:audio|sound)\b|音量|声音|音频/.test(t)
        ? "volume"
        : /brightness|亮度/.test(t)
          ? "brightness"
          : null;

    if (!target) {
      /* transport only for bare commands — "next song by X" / "换一首 X" stay for the AI */
      const tc = t.replace(/\b(?:please|rooki)\b/g, " ").replace(/\s+/g, " ").trim();
      const mPrev = /^(?:(?:previous|prev|go\s+back|back)(?:\s+(?:song|track|one))?|上一首(?:歌|歌曲)?|上一曲)$/.test(tc);
      const mNext = /^(?:(?:next|skip|next\s+(?:song|track|one)|skip\s+(?:this\s+)?(?:song|track|one)?|play\s+next)|下一首(?:歌|歌曲)?|下一曲|切歌|换一首(?:歌|歌曲)?|换首歌)$/.test(tc);
      const mPause = /^(?:pause|暂停|停一下)$/.test(tc) || /\bpause\b|暂停/.test(t);
      const mResume = /^(?:resume|continue|继续|接着放|继续播放)$/.test(tc);
      if (!mPrev && !mNext && !mPause && !mResume) return null;
      const action = mPause ? "pause" : mResume ? "resume" : mNext ? "next" : "previous";
      return {
        run: () =>
          act(
            "media.control",
            { action },
            zh ? "好的，已经处理。" : "Okay, done.",
            zh ? "当前没有正在播放的内容。" : "Nothing is playing right now."
          ),
      };
    }

    const numMatch = t.match(/(\d{1,3})(\s*(%|percent|百分比))?/);
    const to = numMatch ? Math.max(0, Math.min(100, parseInt(numMatch[1], 10))) : null;
    const up = /up|raise|increase|more|louder|调大|调高|加大|提高|大点|大一点/.test(t);
    const down = /down|lower|decrease|reduce|quieter|调小|调低|减小|降低|小点|小一点/.test(t);
    const explicitSet = /\bset\b|\bto\b|到|设为|调成/.test(t);

    if (target === "volume") {
      if (/\bunmute\b|\bunmuted\b|取消静音/.test(t))
        return {
          run: async () => {
            const r = await executeTool(toolByName("system.volume_mute") as ToolDef, { mute: false }, deps());
            quickReply(r.ok ? (zh ? "已取消静音。" : "Unmuted.") : zh ? "取消静音失败。" : "Couldn't unmute.");
          },
        };
      if (/\bmute\b|\bmuted\b|静音/.test(t))
        return {
          run: async () => {
            const r = await executeTool(toolByName("system.volume_mute") as ToolDef, { mute: true }, deps());
            quickReply(r.ok ? (zh ? "已静音。" : "Muted.") : zh ? "静音失败。" : "Couldn't mute.");
          },
        };
      if (to != null)
        return {
          run: async () => {
            const r = await executeTool(toolByName("system.volume_set") as ToolDef, { pct: to }, deps());
            const v = readPct(r, "volume");
            if (!r.ok || v == null) return quickReply(zh ? "设置音量失败。" : "Failed to set the volume.");
            quickReply(zh ? `音量设为 ${v}%。` : `Volume set to ${v}%.`);
          },
        };
      if (up)
        return {
          run: async () => {
            const r = await executeTool(toolByName("system.volume_delta") as ToolDef, { delta: 10 }, deps());
            const v = readPct(r, "volume");
            if (!r.ok) return quickReply(zh ? "调高音量失败。" : "Couldn't turn the volume up.");
            quickReply(v != null ? (zh ? `音量调到 ${v}%。` : `Volume is now ${v}%.`) : zh ? "音量已调大。" : "Volume up.");
          },
        };
      if (down)
        return {
          run: async () => {
            const r = await executeTool(toolByName("system.volume_delta") as ToolDef, { delta: -10 }, deps());
            const v = readPct(r, "volume");
            if (!r.ok) return quickReply(zh ? "调低音量失败。" : "Couldn't turn it down.");
            quickReply(v != null ? (zh ? `音量调到 ${v}%。` : `Volume is now ${v}%.`) : zh ? "音量已调小。" : "Volume down.");
          },
        };
      return {
        run: async () => {
          const r = await executeTool(toolByName("system.volume_get") as ToolDef, {}, deps());
          const v = readPct(r, "volume");
          if (!r.ok || v == null) return quickReply(zh ? "读不到当前音量。" : "Can't read the volume right now.");
          const muted = typeof r.data === "object" && r.data !== null && (r.data as { muted?: unknown }).muted === true;
          quickReply(zh ? `当前音量是 ${v}%。${muted ? "已静音。" : ""}` : `Volume is at ${v}%${muted ? " (muted)" : ""}.`);
        },
      };
    }

    /* brightness — no delta tool, so step via get+set */
    const setBrightness = (v: number) => ({
      run: async () => {
        const r = await executeTool(toolByName("system.brightness_set") as ToolDef, { pct: v }, deps());
        const got = readPct(r, "brightness");
        if (!r.ok || got == null) return quickReply(zh ? "设置亮度失败。" : "Failed to set brightness.");
        quickReply(zh ? `亮度设为 ${got}%。` : `Brightness set to ${got}%.`);
      },
    });
    if (to != null && (explicitSet || (!up && !down))) return setBrightness(to);
    if (up || down) {
      const delta = up ? 15 : -15;
      return {
        run: async () => {
          const g = await executeTool(toolByName("system.brightness_get") as ToolDef, {}, deps());
          const cur = readPct(g, "brightness");
          if (!g.ok || cur == null)
            return quickReply(zh ? "调不了，读不到当前亮度。" : "Can't adjust brightness — can't read the current value.");
          const next = Math.max(0, Math.min(100, cur + delta));
          const r = await executeTool(toolByName("system.brightness_set") as ToolDef, { pct: next }, deps());
          const got = readPct(r, "brightness");
          if (!r.ok || got == null) return quickReply(zh ? "调整亮度失败。" : "Failed to change brightness.");
          quickReply(zh ? `亮度调到 ${got}%。` : `Brightness is now ${got}%.`);
        },
      };
    }
    return {
      run: async () => {
        const r = await executeTool(toolByName("system.brightness_get") as ToolDef, {}, deps());
        const v = readPct(r, "brightness");
        if (!r.ok || v == null) return quickReply(zh ? "读不到当前亮度。" : "Can't read the brightness right now.");
        quickReply(zh ? `当前亮度是 ${v}%。` : `Brightness is at ${v}%.`);
      },
    };
  };

  /* run a command once any media/conflict guard has cleared */
  const dispatchTask = (raw: string, lang: Lang, keepMusic: boolean) => {
    const fast = matchFastCommand(raw, lang);
    if (fast) {
      pushMsg({ role: "user", text: raw });
      void fast.run();
      return;
    }
    if (busyRef.current || turnRef.current || sttPendingRef.current) {
      /* a turn is in flight — hold the request, re-inject it when it finishes */
      pendingRef.current.push(raw);
      return;
    }
    void rememberLanguage(replyLangRef.current);
    captureFeedback(raw);
    pushMsg({ role: "user", text: raw });
    floatConversation(raw, "", "thinking");
    /* keep research/images/chart data so tabs can be reopened on command;
       a new research or chart request overwrites it */
    /* unrelated tasks minimize the media tab, but the widget stays mounted and
       the song keeps playing in the background */
    if (
      !keepMusic &&
      !/\b(?:play|song|songs|music|video|pause|resume|next|previous|queue|add|put|track|playlist)\b/i.test(raw)
    ) {
      setMediaOpen(false);
    }
    setDataOpen(false);
    setResearchOpen(false);
    /* new turn owns the floor: stop any old reply, drop old audio */
    clearCap();
    cancelSpeech();
    resetRecord();
    if (anyProviderConfigured(settings)) {
      setPhaseBoth("thinking");
      turnRef.current = true;
      const seq = ++turnSeqRef.current;
      aiTurn(raw, lang, seq, replyLangRef.current).finally(() => {
        if (seq !== turnSeqRef.current) return; /* superseded/cancelled */
        turnRef.current = false;
        /* run any command that arrived while this turn was busy */
        const next = pendingRef.current.shift();
        if (next) send(next);
      });
    } else {
      fallbackSend(raw, lang);
    }
  };

  const BACKGROUND_WORDS =
    /\b(?:in|to)\s+(?:the\s+)?background|keep\s+(?:the\s+)?(?:music|song|it|playing|music\s+playing)|(?:music|song)\s+(?:keeps?|can|should|continues?)\s+(?:playing|continue|play)|while\s+(?:the\s+)?(?:music|song|it)\s+(?:plays?|keeps?\s+playing|continues?)|continue\s+playing|don'?t\s+(?:stop|close|pause)\s+(?:the\s+)?(?:music|song|player)|background\s+music|music\s+in\s+(?:the\s+)?background/i;
  const CLOSE_MUSIC_WORDS =
    /\b(?:stop|close|turn\s+off|shut\s+down|shut|kill|remove|end)\s+(?:the\s+|that\s+|this\s+)?(?:music|song|songs|track|playback|player|video|it|tab)\b|\bwithout\s+(?:the\s+)?(?:music|any\s+music|sound)\b|\bno\s+music\b|\b(?:music|song)\s+(?:off|stopped)\b/i;
  const SYSTEM_NEUTRAL =
    /\b(?:volume|mute|unmute|louder|quieter|brightness|brighter|dimmer|wifi|wi-fi|bluetooth|system\s+info|storage|battery|time|date|weather|temperature)\b|音量|亮度|静音|时间|日期|天气/i;

  const isMediaOwnCommand = (raw: string): boolean => {
    const s = raw.trim();
    if (parseQueuePhrase(s)) return true;
    if (/^(?:add|put|queue)\s+.+\s+(?:to|in|into|on)\s+(?:the\s+)?queue\b/i.test(s)) return true;
    if (/^what(?:'s| is)\s+(?:playing|this song|the song)/i.test(s)) return true;
    if (/^(?:pause|resume|stop|skip|next|previous|queue|play)\b/i.test(s)) {
      const rest = s.replace(/^(?:please\s+)?(?:pause|resume|stop|skip|next|previous|queue|play)\b/i, "").trim();
      if (!rest) return true;
      if (
        /^(?:the\s+|my\s+|this\s+)?(?:music|song|songs|track|tracks|playback|player|video|playlist|it|this|that)\b/i.test(rest) &&
        !/\b(?:and|then|while)\b/i.test(rest)
      )
        return true;
      if (/^[^,;]{1,60}$/.test(rest) && !/\b(?:and|then|while|remind|open|research|search|find|write|draw|schedule|set|tell|check|close|stop)\b/i.test(rest))
        return true;
    }
    return false;
  };

  const send = (input: string) => {
    /* fix mistyped words against command words + remembered places/names */
    const raw = correctSpelling(input);
    /* one emotional-arc update per user message (mood, rapport, playfulness) */
    noteCharacterTurn(raw);
    const replyLang = detectLang(raw);
    const lang: Lang = replyLang === "zh" ? "zh" : "en";
    langRef.current = lang;
    replyLangRef.current = replyLang;
    lastUserRef.current = raw;

    const mediaActive = !!mediaRef.current && mediaPlayingRef.current;
    const compound = /\b(?:and|then|while|after)\b/i.test(raw);

    /* explicit "close/stop the music" (with or without a task attached) */
    if (mediaActive && CLOSE_MUSIC_WORDS.test(raw) && !/\bpause\b/i.test(raw)) {
      if (compound) {
        stopMusic();
        dispatchTask(raw, lang, false);
        return;
      }
      pushMsg({ role: "user", text: raw });
      stopMusic();
      quickReply(lang === "zh" ? "音乐已停止。" : "Music stopped.");
      return;
    }

    /* system controls and media commands never disturb or hide the playing song */
    const keepPanel = isMediaOwnCommand(raw) || SYSTEM_NEUTRAL.test(raw) || BACKGROUND_WORDS.test(raw);
    dispatchTask(raw, lang, keepPanel);
  };

  /* ---------------- render ---------------- */

  if (!booted) {
    return (
      <BootScreen
        onComplete={(checks) => {
          bootReportRef.current = checks.map((c) => ({ label: c.label, state: c.state }));
          setBooted(true);
        }}
      />
    );
  }

  /* welcome popup owns the screen until the spoken greeting ends (or is
     skipped); only then does the main layout mount and listening begin */
  if (bootStage !== "live") {
    return (
      <>
        <Background />
        <BootGreetingPopup data={bootPopup} onClose={closeBootGreeting} locked={!bootSpeechDone} />
      </>
    );
  }

  return (
    <>
      <Background />
      <div className="vignette" />
      <div className="grain" />

      {/* daily briefing overlay — first login of day */}
      {showBriefing && briefingData && (
        <DailyBriefing
          data={briefingData}
          onDismiss={() => setShowBriefing(false)}
        />
      )}

      <header className="topbar">
        <div className="brand">
          <i className="dot" />
          <span>ROOKI</span>
        </div>
        <button
          className={`icon-btn${speakOn ? "" : " off"}`}
          onClick={() => setSpeakOn((v) => !v)}
          title={speakOn ? "voice on" : "voice off"}
          aria-label="toggle voice"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M8 2.5v3.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            <path d="M4.5 5.6a3.5 3.5 0 0 0 7 0" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            <path d="M3.4 7.2a4.6 4.6 0 0 0 9.2 0M8 11.8V14" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </button>
        <button
          className="icon-btn"
          onClick={() => {
            const open = !mapOpen;
            setMapOpen(open);
            if (open) setStackTab("map");
          }}
          title="map"
          aria-label="open map"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path d="M2 4.1l3.9-1.3 4.2 1.5L14 3v9.9l-3.9 1.3-4.2-1.5L2 13V4.1z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
            <path d="M5.9 2.8v9.7M10.1 4.3v9.8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
        <button
          className="icon-btn"
          onClick={() => {
            const open = !schedOpen;
            setSchedOpen(open);
            if (open) setStackTab("sched");
          }}
          title="scheduler"
          aria-label="open scheduler"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.3" />
            <path d="M8 4.5V8l2.4 1.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </button>
        <button
          className="icon-btn"
          onClick={() => setSettingsOpen(true)}
          title="settings"
          aria-label="open settings"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.3" />
            <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
        <button
          className="icon-btn stop-task"
          onClick={() => stopTaskRef.current()}
          title="stop task"
          aria-label="stop task"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
            <rect x="4" y="4" width="8" height="8" rx="1.6" fill="currentColor" />
          </svg>
        </button>
        {window.rookiDesktop && (
          <>
            <button
              className="icon-btn"
              onClick={() => window.rookiDesktop!.windowMode("minimized")}
              title="minimize window"
              aria-label="minimize window"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path d="M2.5 11.5h11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
            </button>
            <button
              className="icon-btn"
              onClick={() => window.rookiDesktop!.toggleMaximize()}
              title="maximize / restore window"
              aria-label="maximize window"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <rect x="3" y="3" width="10" height="10" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
              </svg>
            </button>
          </>
        )}
      </header>

      <main className="stage">
        <div className={`link-line r${researchOpen ? " on" : ""}`} />
        <div className={`link-line l${dataOpen ? " on" : ""}`} />

        <section className="core-zone">
          <VoiceCore />
          <div>
            <div className="core-label">{loc(LABELS[phase], langRef.current)}</div>
            {phase === "idle" && (
              <div className="core-sub">
                {langRef.current === "zh" ? "我能帮你做什么？" : "How can I help?"}
              </div>
            )}
            <VocalMeter />
          </div>
        </section>
      </main>

        <div
          className={`panel-stack${researchOpen || schedOpen || mapOpen ? " on" : ""}`}
          data-tab={stackTab}
          data-size={sizeForPanel(layoutSizes, stackTab === "sched" ? "calendar" : stackTab)}
        >
        <div
          className={`carousel-tabs dock-tabs${(researchOpen ? 2 : 0) + (schedOpen ? 1 : 0) + (mapOpen ? 1 : 0) >= 4 ? " compact" : ""}`}
          role="tablist"
          aria-label="Right dock"
        >
          {researchOpen && (
            <button
              role="tab"
              aria-selected={stackTab === "research"}
              data-accent="violet"
              className={`carousel-tab${stackTab === "research" ? " active" : ""}`}
              onClick={() => setStackTab("research")}
              aria-label="Research"
            >
              <svg className="dock-ico" viewBox="0 0 16 16" fill="none" aria-hidden>
                <circle cx="7" cy="7" r="4.2" stroke="currentColor" strokeWidth="1.4" />
                <path d="M10.2 10.2 13.5 13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
              <span>Research</span>
            </button>
          )}
          {researchOpen && (
            <button
              role="tab"
              aria-selected={stackTab === "images"}
              data-accent="cyan"
              className={`carousel-tab${stackTab === "images" ? " active" : ""}`}
              onClick={() => setStackTab("images")}
              aria-label="Images"
            >
              <svg className="dock-ico" viewBox="0 0 16 16" fill="none" aria-hidden>
                <rect x="2.2" y="3" width="11.6" height="10" rx="2" stroke="currentColor" strokeWidth="1.4" />
                <circle cx="5.8" cy="6.4" r="1" fill="currentColor" />
                <path d="M3 11.4l2.8-2.6 2.2 1.9 1.7-1.4 2.9 2.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>Images</span>
            </button>
          )}
          {schedOpen && (
            <button
              role="tab"
              aria-selected={stackTab === "sched"}
              data-accent="amber"
              className={`carousel-tab dock-tab${stackTab === "sched" ? " active" : ""}`}
              onClick={() => setStackTab("sched")}
              aria-label="Calendar"
            >
              <svg className="dock-ico" viewBox="0 0 16 16" fill="none" aria-hidden>
                <rect x="2.5" y="3.5" width="11" height="10" rx="2" stroke="currentColor" strokeWidth="1.4" />
                <path d="M2.5 6.5h11M5.5 2v2.6M10.5 2v2.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
              <span>{langRef.current === "zh" ? "日程" : "Calendar"}</span>
            </button>
          )}
          {mapOpen && (
            <button
              role="tab"
              aria-selected={stackTab === "map"}
              data-accent="red"
              className={`carousel-tab dock-tab${stackTab === "map" ? " active" : ""}`}
              onClick={() => setStackTab("map")}
              aria-label="Map"
            >
              <svg className="dock-ico" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path d="M8 14s4.2-4 4.2-7.2A4.2 4.2 0 0 0 3.8 6.8C3.8 10 8 14 8 14z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                <circle cx="8" cy="6.7" r="1.4" stroke="currentColor" strokeWidth="1.3" />
              </svg>
              <span>{langRef.current === "zh" ? "地图" : "Map"}</span>
            </button>
          )}
        </div>
        <div
          className={`carousel-track${stackTab === "images" ? " slide-images" : ""}${stackTab === "research" || stackTab === "images" ? "" : " dock-off"}`}
        >
          <div className="carousel-slide">
            <ResearchPanel
              open={researchOpen}
              active={researchActive}
              logs={logs}
              result={result}
              lang={langRef.current}
              view={researchView}
              onView={setResearchView}
              onSearch={(q) => {
                const query = q.trim();
                if (query) void startResearch(query, langRef.current);
              }}
              onClose={() => {
                clearTimers();
                setResearchOpen(false);
                setResearchActive(false);
              }}
            />
          </div>
          <div className="carousel-slide">
            <ImagePanel
              open={researchOpen}
              images={images}
              links={imageLinks}
              query={imageQuery}
              loading={imagesLoading}
              lang={langRef.current}
              onClose={() => {
                clearTimers();
                setResearchOpen(false);
                setResearchActive(false);
              }}
            />
          </div>
        </div>
        <SchedulerPanel
          open={schedOpen && stackTab === "sched"}
          onClose={() => setSchedOpen(false)}
          hint={schedHint}
        />
          {mapOpen && <MapPanel seed={mapSeed} onClose={() => setMapOpen(false)} />}
        </div>

      <div className="panel-stack left" data-size={sizeForPanel(layoutSizes, mediaOpen ? "media" : "chart")}>
        <DataPanel
          open={dataOpen}
          chart={chart}
          diagram={diagram}
          diagramOpen={diagramOpen}
          media={media}
          mediaOpen={mediaOpen}
          lang={langRef.current}
          onQueueChange={(queue) => setMedia((m) => (m ? { ...m, queue } : m))}
          onClose={() => {
            setDataOpen(false);
            setDiagramOpen(false);
            setMediaOpen(false);
          }}
        />
      </div>


      <ChatPanel
        messages={messages}
        lang={langRef.current}
        listRef={chatListRef}
        phase={phase}
        listening={phase === "listening"}
        stt={sttText}
        sttBusy={sttBusy}
        sttErr={sttErr}
        onSend={send}
        onToggleVoice={toggleVoice}
      />

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        onChange={(s) => {
          setSettings(s);
          saveSettings(s);
        }}
        onClose={() => setSettingsOpen(false)}
        onClearMemory={() => {
          clearMemories();
          answer(langRef.current === "zh" ? "记忆已清空。" : "Memory cleared.");
        }}
      />

      <SchedulerToasts />

      {import.meta.env.DEV && (
        <button
          className={`dbg-toggle${debugOpen ? " on" : ""}`}
          onClick={() => setDebugOpen((v) => !v)}
          aria-label="toggle debug panel"
        >
          <span className="dbg-toggle-dot" />
          DEBUG
        </button>
      )}
      {import.meta.env.DEV && <DebugPanel trace={trace} open={debugOpen} />}
    </>
  );
}