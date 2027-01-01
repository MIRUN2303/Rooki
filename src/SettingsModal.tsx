import { useEffect, useState, useCallback } from "react";
import {
  activeProviderId,
  anyProviderConfigured,
  effectiveModel,
  fetchModelsFor,
  providerConfigured,
  PROVIDER_INFO,
  PROVIDER_ORDER,
  suggestedModel,
  testProvider,
  testAllProviders,
  type ProviderId,
  type ProviderTestResult,
  type Settings,
} from "./memory";
import {
  enumerateAudioInputDevices,
  enumerateAudioOutputDevices,
  isOutputDeviceSupported,
  setInputDeviceId,
  setOutputDeviceId,
  getInputDeviceId,
  setTtsVoice,
  speak,
} from "./voice";

interface TtsVoiceOption {
  id: string;
  label: string;
  description: string;
  installed: boolean;
}

const FALLBACK_VOICES: TtsVoiceOption[] = [
  { id: "en_US-hfc_female-medium", label: "HFC Female", description: "US female · warm and natural", installed: true },
  { id: "en_US-amy-medium", label: "Amy", description: "US female · bright and upbeat", installed: true },
  { id: "en_US-lessac-medium", label: "Lessac", description: "US female · clear narrator", installed: true },
  { id: "en_GB-alba-medium", label: "Alba", description: "Scottish female · soft accent", installed: true },
  { id: "en_US-ryan-high", label: "Ryan", description: "US male · deep, high quality", installed: true },
  { id: "en_US-hfc_male-medium", label: "HFC Male", description: "US male · warm and natural", installed: true },
  { id: "en_US-joe-medium", label: "Joe", description: "US male · casual", installed: true },
  { id: "en_GB-alan-medium", label: "Alan", description: "UK male · calm British", installed: true },
];
const DEFAULT_TTS_VOICE = "en_US-hfc_female-medium";
import {
  formatLocationFull,
  getLocationSnapshot,
  onLocationChange,
  queryLocationPermission,
  refreshLocation,
  type LocationPermission,
  type LocationSnapshot,
} from "./location";

type SettingsSection = "general" | "audio" | "ai" | "location" | "desktop";

function permissionLabel(p: LocationPermission): string {
  if (p === "granted") return "Granted";
  if (p === "denied") return "Denied";
  if (p === "unsupported") return "Not supported";
  return "Not requested";
}

function detectionLabel(status: LocationSnapshot["status"]): string {
  if (status === "active") return "Active";
  if (status === "searching") return "Searching…";
  if (status === "failed") return "Failed";
  return "Not checked";
}

function sourceLabel(snap: LocationSnapshot): string {
  if (!snap.provider) return "—";
  if (snap.provider === "windows-native") {
    return `Windows location service${snap.positionSource ? ` (${snap.positionSource})` : ""}`;
  }
  if (snap.provider === "browser-gps") return "Browser geolocation";
  if (snap.provider === "ip-approx") return "Network estimate (IP) — approximate";
  return snap.provider;
}

interface Props {
  open: boolean;
  settings: Settings;
  onChange: (s: Settings) => void;
  onClose: () => void;
  onClearMemory: () => void;
}

export default function SettingsModal({ open, settings, onChange, onClose, onClearMemory }: Props) {
  const [tests, setTests] = useState<Partial<Record<ProviderId, ProviderTestResult>>>({});
  const [testing, setTesting] = useState<ProviderId | "all" | null>(null);
  const [modelLists, setModelLists] = useState<Partial<Record<ProviderId, string[]>>>({});
  const [notes, setNotes] = useState<Partial<Record<ProviderId, string>>>({});
  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [section, setSection] = useState<SettingsSection>("general");
  const [locSnap, setLocSnap] = useState<LocationSnapshot>(() => getLocationSnapshot());
  const [locPerm, setLocPerm] = useState<LocationPermission>(() => getLocationSnapshot().permission);
  const [locBusy, setLocBusy] = useState(false);
  const [voices, setVoices] = useState<TtsVoiceOption[]>(FALLBACK_VOICES);
  const [voiceServer, setVoiceServer] = useState<"checking" | "online" | "offline">("checking");
  const isDesktop = typeof window !== "undefined" && !!window.rookiDesktop;
  const sections: { id: SettingsSection; label: string; sub: string }[] = [
    { id: "general", label: "General", sub: "Name & memory" },
    { id: "audio", label: "Audio", sub: "Mic & speaker" },
    { id: "ai", label: "AI Model", sub: "Providers & keys" },
    { id: "location", label: "Location", sub: "GPS & diagnostics" },
    ...(isDesktop ? [{ id: "desktop" as const, label: "Desktop", sub: "Window & card" }] : []),
  ];

  const refreshDevices = useCallback(async () => {
    const [inputs, outputs] = await Promise.all([
      enumerateAudioInputDevices(),
      enumerateAudioOutputDevices(),
    ]);
    setInputDevices(inputs);
    setOutputDevices(outputs);
  }, []);

  useEffect(() => {
    if (!open) return;
    refreshDevices();
    navigator.mediaDevices.addEventListener("devicechange", refreshDevices);
    return () => navigator.mediaDevices.removeEventListener("devicechange", refreshDevices);
  }, [open, refreshDevices]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setVoiceServer("checking");
    fetch("http://127.0.0.1:8767/v1/voices")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`tts ${r.status}`))))
      .then((j: { voices?: TtsVoiceOption[] }) => {
        if (!alive) return;
        if (Array.isArray(j.voices) && j.voices.length) setVoices(j.voices);
        setVoiceServer("online");
      })
      .catch(() => {
        if (!alive) return;
        setVoices(FALLBACK_VOICES);
        setVoiceServer("offline");
      });
    return () => {
      alive = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLocSnap(getLocationSnapshot());
    void queryLocationPermission().then((p) => {
      if (alive) setLocPerm(p);
    });
    const off = onLocationChange((s) => {
      if (!alive) return;
      setLocSnap(s);
      setLocPerm(s.permission);
    });
    return () => {
      alive = false;
      off();
    };
  }, [open]);

  const refreshLocationNow = async () => {
    setLocBusy(true);
    try {
      const snap = await refreshLocation({ force: true, allowApprox: true });
      setLocSnap(snap);
      setLocPerm(snap.permission);
    } finally {
      setLocBusy(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setTests({});
    setNotes({});
    /* live model lists: detect a local server even before a model is chosen */
    for (const id of PROVIDER_ORDER) {
      if (PROVIDER_INFO[id].requiresKey && !providerConfigured(settings, id)) continue;
      fetchModelsFor(settings, id).then((live) => {
        if (!live.length) return;
        setModelLists((prev) => ({ ...prev, [id]: live }));
        if (!settings.providers[id].model.trim()) setProvider(id, { model: live[0] });
      });
    }
  }, [open]);

  if (!open) return null;

  const setProvider = (id: ProviderId, patch: Partial<{ key: string; model: string; baseUrl: string }>) =>
    onChange({
      ...settings,
      providers: { ...settings.providers, [id]: { ...settings.providers[id], ...patch } },
    });

  const runTest = async (id: ProviderId) => {
    setTesting(id);
    setTests((prev) => ({ ...prev, [id]: undefined }));
    let s = settings;
    let note = "";
    let r = await testProvider(s, id);
    if (!r.ok && r.error) {
      /* auto-fix model problems from the provider's OWN live catalog —
         never from a paid/stale suggestion. Only live models are allowed. */
      const live = modelLists[id] ?? [];
      if (!live.length && providerConfigured(settings, id)) {
        const fetched = await fetchModelsFor(settings, id);
        if (fetched.length) {
          setModelLists((prev) => ({ ...prev, [id]: fetched }));
          live.push(...fetched);
        }
      }
      const sug = suggestedModel(r.error);
      const pick =
        sug && live.includes(sug)
          ? sug
          : r.error.type === "model_error" && live.length
            ? live[0]
            : "";
      if (pick && pick !== settings.providers[id].model) {
        s = { ...s, providers: { ...s.providers, [id]: { ...s.providers[id], model: pick } } };
        onChange(s);
        note = `Using live model "${pick}" — updated, retesting…`;
        r = await testProvider(s, id);
      }
    }
    setTests((prev) => ({ ...prev, [id]: r }));
    setTesting(null);
    setNotes((prev) => ({ ...prev, [id]: note }));
  };

  const runTestAll = async () => {
    setTesting("all");
    setTests({});
    const results = await testAllProviders(settings);
    const map: Partial<Record<ProviderId, ProviderTestResult>> = {};
    for (const r of results) map[r.id] = r;
    setTests(map);
    setTesting(null);
  };

  const activeId = activeProviderId(settings);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="settings-head-title">
            <span className="settings-eyebrow">ROOKI · CONTROL</span>
            <h3>Settings</h3>
          </div>
          <button className="icon-btn settings-close" onClick={onClose} aria-label="close settings">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-nav" aria-label="settings sections">
            {sections.map((s) => (
              <button
                key={s.id}
                className={`settings-nav-btn${section === s.id ? " on" : ""}`}
                onClick={() => setSection(s.id)}
              >
                <span className="settings-nav-label">{s.label}</span>
                <small>{s.sub}</small>
              </button>
            ))}
            <div className="settings-nav-status">
              <i className={`status-dot${anyProviderConfigured(settings) ? "" : " off"}`} />
              <span>
                {activeId
                  ? `${PROVIDER_INFO[activeId].name} · ${settings.providers[activeId].model || effectiveModel(settings, activeId)}`
                  : "No model configured"}
              </span>
            </div>
          </nav>

          <div className="modal-body settings-pane">
            {section === "general" && (
              <>
                <div className="set-group">
                  <span className="set-group-title">Identity</span>
                  <div className="set-grid">
                    <label className="set-field">
                      <span>Assistant name</span>
                      <input
                        type="text"
                        value={settings.assistantName}
                        onChange={(e) => onChange({ ...settings, assistantName: e.target.value })}
                      />
                    </label>
                    <label className="set-field">
                      <span>Master name</span>
                      <input
                        type="text"
                        value={settings.masterName}
                        onChange={(e) => onChange({ ...settings, masterName: e.target.value })}
                      />
                    </label>
                  </div>
                </div>

                <div className="set-group">
                  <span className="set-group-title">Memory</span>
                  <label className="set-row set-toggle">
                    <span>
                      Keep memory on
                      <small>Remember facts, preferences and past conversations.</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.memoryOn}
                      onChange={(e) => onChange({ ...settings, memoryOn: e.target.checked })}
                    />
                  </label>
                  <button className="set-btn danger" onClick={onClearMemory}>
                    Clear memory
                  </button>
                </div>
              </>
            )}

            {section === "audio" && (
              <>
              <div className="set-group">
                <span className="set-group-title">Audio devices</span>
                <label className="set-field">
                  <span>Input device</span>
                  <select
                    value={settings.audioInputDeviceId || ""}
                    onChange={(e) => {
                      const deviceId = e.target.value || null;
                      onChange({ ...settings, audioInputDeviceId: deviceId ?? undefined });
                      setInputDeviceId(deviceId);
                    }}
                  >
                    <option value="">Default</option>
                    {inputDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || `Microphone ${inputDevices.indexOf(d) + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="set-field">
                  <span>Output device</span>
                  <select
                    value={settings.audioOutputDeviceId || ""}
                    disabled={!isOutputDeviceSupported()}
                    onChange={(e) => {
                      const deviceId = e.target.value || null;
                      onChange({ ...settings, audioOutputDeviceId: deviceId ?? undefined });
                      setOutputDeviceId(deviceId);
                    }}
                  >
                    <option value="">Default</option>
                    {outputDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || `Speaker ${outputDevices.indexOf(d) + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
                {!isOutputDeviceSupported() && (
                  <p className="set-hint">Output device selection isn't supported by this browser.</p>
                )}
              </div>

              <div className="set-group">
                <span className="set-group-title">Voice</span>
                <label className="set-field">
                  <span>ROOKI voice</span>
                  <select
                    value={settings.ttsVoice || DEFAULT_TTS_VOICE}
                    onChange={(e) => {
                      const v = e.target.value;
                      onChange({ ...settings, ttsVoice: v });
                      setTtsVoice(v);
                    }}
                  >
                    {!voices.some((v) => v.id === (settings.ttsVoice || DEFAULT_TTS_VOICE)) && (
                      <option value={settings.ttsVoice || DEFAULT_TTS_VOICE}>
                        {settings.ttsVoice || DEFAULT_TTS_VOICE}
                      </option>
                    )}
                    {voices.map((v) => (
                      <option key={v.id} value={v.id} disabled={!v.installed}>
                        {v.label} — {v.description}{v.installed ? "" : " (not installed)"}
                      </option>
                    ))}
                    <option value="system">System voice — browser Web Speech fallback</option>
                  </select>
                </label>
                <div className="set-row">
                  <span>
                    Preview
                    <small>
                      {voiceServer === "checking"
                        ? "Checking local voice server…"
                        : voiceServer === "online"
                          ? "Local Piper voices — instant, offline, no API keys."
                          : "Voice server offline — voices play after it starts."}
                    </small>
                  </span>
                  <button
                    className="set-btn"
                    onClick={() => {
                      const v = settings.ttsVoice || DEFAULT_TTS_VOICE;
                      setTtsVoice(v);
                      speak("Hey, I'm ROOKI. This is how I sound like your friend.", "en");
                    }}
                  >
                    Test voice
                  </button>
                </div>
                <p className="set-hint">
                  English voices only for now. Male picks: Ryan, HFC Male, Joe or Alan. Replies and the loading screen use this Piper voice (the loading screen picks it up from the next launch; System voice only affects replies).
                </p>
              </div>
              </>
            )}

            {section === "location" && (
              <div className="set-group">
                <span className="set-group-title">Location diagnostics</span>
                <div className="set-row">
                  <span>Permission</span>
                  <span className={`set-tag ${locPerm === "granted" ? "ok" : ""}`}>
                    {permissionLabel(locPerm === "unknown" ? locSnap.permission : locPerm)}
                  </span>
                </div>
                <div className="set-row">
                  <span>Detection</span>
                  <span>{locBusy || locSnap.status === "searching" ? "Searching…" : detectionLabel(locSnap.status)}</span>
                </div>
                <div className="set-row">
                  <span>Detected location</span>
                  <span>{locSnap.location ? formatLocationFull(locSnap.location) : "—"}</span>
                </div>
                <div className="set-row">
                  <span>Coordinates</span>
                  <span>
                    {locSnap.location
                      ? `${locSnap.location.latitude.toFixed(6)}, ${locSnap.location.longitude.toFixed(6)}`
                      : "—"}
                  </span>
                </div>
                <div className="set-row">
                  <span>Accuracy</span>
                  <span>
                    {locSnap.location?.accuracy != null
                      ? `${locSnap.location.approximate ? "~" : "±"}${Math.round(locSnap.location.accuracy)} m`
                      : "—"}
                  </span>
                </div>
                <div className="set-row">
                  <span>Last updated</span>
                  <span>
                    {locSnap.updatedAt ? new Date(locSnap.updatedAt).toLocaleString() : "—"}
                  </span>
                </div>
                <div className="set-row">
                  <span>Source</span>
                  <span>{sourceLabel(locSnap)}</span>
                </div>
                {locSnap.location?.approximate && (
                  <p className="set-hint err">
                    This is a coarse network (IP) estimate, not a device fix.
                  </p>
                )}
                {locSnap.error && <p className="set-hint err">{locSnap.error}</p>}
                <button className="set-btn" disabled={locBusy} onClick={refreshLocationNow}>
                  {locBusy || locSnap.status === "searching" ? "Refreshing…" : "Refresh location"}
                </button>
                <p className="set-hint">
                  Desktop uses Windows location services (Wi-Fi/GPS) via the native Windows provider; a
                  browser uses geolocation. Addresses come from OpenStreetMap Nominatim / Photon. IP estimates
                  are only used as a clearly marked fallback.
                </p>
              </div>
            )}

            {section === "desktop" && isDesktop && (
              <div className="set-group">
                <span className="set-group-title">Minimized card</span>
                <div className="set-row">
                  <span>Minimize myself</span>
                  <button className="set-btn" onClick={() => window.rookiDesktop!.windowMode("minimized")}>
                    Minimize to card
                  </button>
                </div>
                <p className="set-hint">
                  Tucks ROOKI into a compact always-on-top card with live status rings and a Maximize
                  button. Opening an external app minimizes to the card automatically.
                </p>
              </div>
            )}

            {section === "ai" && (
              <>
                <div className="set-group">
                  <span className="set-group-title">Active model</span>
                  <p className="set-hint">
                    ROOKI answers with the selected model. If it is unreachable, it falls back to the other
                    connected models. Keys stay in this browser and never appear in logs.
                  </p>
                  <label className="set-field">
                    <span>Active model</span>
                    <select
                      value={activeProviderId(settings) ?? ""}
                      onChange={(e) =>
                        onChange({
                          ...settings,
                          activeProvider: (e.target.value || undefined) as ProviderId | undefined,
                        })
                      }
                    >
                      {PROVIDER_ORDER.filter((id) => providerConfigured(settings, id)).map((id) => (
                        <option key={id} value={id}>
                          {PROVIDER_INFO[id].name} — {effectiveModel(settings, id)}
                        </option>
                      ))}
                      {!anyProviderConfigured(settings) && <option value="">Not configured</option>}
                    </select>
                  </label>
                </div>

                <div className="set-providers">
                  {PROVIDER_ORDER.map((id) => {
                    const info = PROVIDER_INFO[id];
                    const cfg = settings.providers[id];
                    const test = tests[id];
                    const busy = testing === id;
                    const configured = providerConfigured(settings, id);
                    const live = modelLists[id] ?? [];
                    const model = cfg.model.trim() || info.defaultModels[0];
                    return (
                      <div className={`set-card${configured ? " ok" : ""}`} key={id}>
                        <div className="set-row set-card-head">
                          <span>
                            {info.name}
                            {id === "ollama" && <span className="set-tag">local</span>}
                          </span>
                          <span className={`set-tag ${configured ? "ok" : ""}`}>
                            {!info.requiresKey ? (configured ? "ready" : "no model") : configured ? "key set" : "no key"}
                          </span>
                        </div>
                        {info.requiresKey && (
                          <label className="set-field">
                            <span>API key</span>
                            <input
                              type="password"
                              value={cfg.key}
                              placeholder="paste your key here"
                              onChange={(e) => setProvider(id, { key: e.target.value })}
                            />
                          </label>
                        )}
                        <label className="set-field">
                          <span>{info.requiresKey ? "Base URL (optional)" : "Server URL"}</span>
                          <input
                            type="text"
                            value={cfg.baseUrl ?? ""}
                            placeholder={info.baseUrl}
                            onChange={(e) => setProvider(id, { baseUrl: e.target.value })}
                          />
                        </label>
                        <label className="set-field">
                          <span>Model</span>
                          {live.length > 0 ? (
                            <select value={model} onChange={(e) => setProvider(id, { model: e.target.value })}>
                              {!live.includes(model) && <option value={model}>{model} (not running)</option>}
                              {live.map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={cfg.model}
                              placeholder={info.defaultModels[0]}
                              onChange={(e) => setProvider(id, { model: e.target.value })}
                            />
                          )}
                        </label>
                        {id === "ollama" && (
                          <p className="set-hint">Local Ollama server — no API key needed. Install a model and it appears here.</p>
                        )}
                        <button className="set-btn" disabled={busy || testing === "all" || !configured} onClick={() => runTest(id)}>
                          {busy ? "Testing…" : "Test connection"}
                        </button>
                        {test && (
                          <p className={`set-hint ${test.ok ? "ok" : "err"}`}>
                            {test.ok
                              ? `CONNECTED — ${test.name} · ${test.model} · ${test.latencyMs}ms`
                              : `FAILED — ${test.name}: ${test.error?.message ?? "unknown error"}`}
                          </p>
                        )}
                        {notes[id] && <p className="set-hint">{notes[id]}</p>}
                      </div>
                    );
                  })}
                </div>

                <div className="set-ai-foot">
                  <button className="set-btn" disabled={testing === "all" || !anyProviderConfigured(settings)} onClick={runTestAll}>
                    {testing === "all" ? "Testing all…" : "Test all connections"}
                  </button>
                  {!anyProviderConfigured(settings) && (
                    <p className="set-hint err">
                      No model configured — set up local Ollama or add a cloud API key above. Without one,
                      ROOKI falls back to local-only tools and says so honestly.
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="modal-foot">
          <span className="settings-foot-note">Changes save instantly</span>
          <button className="set-btn primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}