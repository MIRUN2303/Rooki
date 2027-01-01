/* Spoken welcome popup shown while the boot greeting plays. The main layout
   mounts and listening starts only after this closes (auto 1 s after speech
   ends, or immediately on click / X / Esc with speech cut). */
import { useEffect } from "react";
import type { BootModuleStatus } from "./bootGreeting";

export interface BootGreetingPopupData {
  line: string;
  greeting: string;
  lang: "en" | "zh";
  modules: BootModuleStatus[];
  location: string | null;
  weather: { temp: number; condition: string; high: number; low: number; rain: number } | null;
  time: string;
}

function moduleStateLabel(state: string, zh: boolean): string {
  if (state === "ok") return zh ? "已就绪" : "Ready";
  if (state === "degraded") return zh ? "预热中" : "Warming up";
  if (state === "error") return zh ? "未启动" : "Failed";
  return state;
}

export default function BootGreetingPopup({
  data,
  onClose,
}: {
  data: BootGreetingPopupData | null;
  onClose: () => void;
}) {
  const zh = data?.lang === "zh";
  const body = data
    ? data.line
        .slice(data.greeting.length)
        .replace(/^[.!。,\s]+/, "")
        .trim()
    : "";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter" || e.key === " ") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="boot-pop"
      role="dialog"
      aria-modal="true"
      aria-label={zh ? "ROOKI 欢迎" : "ROOKI welcome"}
      onClick={onClose}
    >
      <div className="boot-pop-aura a1" />
      <div className="boot-pop-aura a2" />
      <div className="boot-pop-card">
        <div className="boot-pop-head">
          <div className="boot-pop-brand">
            <i className="boot-pop-pulse" />
            <span>ROOKI</span>
          </div>
          <button
            className="boot-pop-x"
            type="button"
            aria-label={zh ? "跳过并开始聆听" : "Skip and start listening"}
            title={zh ? "跳过" : "Skip"}
            onClick={onClose}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
              <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {!data ? (
          <div className="boot-pop-wait">
            <div className="boot-pop-orb" />
            <span>{zh ? "正在唤醒…" : "Waking up…"}</span>
          </div>
        ) : (
          <>
            <h1 className="boot-pop-greet">{data.greeting}</h1>
            {body && <p className="boot-pop-line">{body}</p>}

            <ul className="boot-pop-mods">
              {data.modules.map((m, i) => (
                <li key={`${m.label}-${i}`} data-state={m.state}>
                  <i />
                  <span>{m.label}</span>
                  <em>{moduleStateLabel(m.state, zh)}</em>
                </li>
              ))}
            </ul>

            <div className="boot-pop-facts">
              {data.location && (
                <div className="boot-pop-fact">
                  <span className="boot-pop-fact-label">{zh ? "位置" : "Location"}</span>
                  <span className="boot-pop-fact-value">{data.location}</span>
                </div>
              )}
              {data.weather && (
                <div className="boot-pop-fact">
                  <span className="boot-pop-fact-label">{zh ? "天气" : "Weather"}</span>
                  <span className="boot-pop-fact-value">
                    {Math.round(data.weather.temp)}°C{data.weather.condition ? ` · ${data.weather.condition}` : ""}
                    <em>
                      {zh ? "高" : "H"} {Math.round(data.weather.high)}° / {zh ? "低" : "L"} {Math.round(data.weather.low)}°
                      {data.weather.rain >= 40 ? ` · ${Math.round(data.weather.rain)}%` : ""}
                    </em>
                  </span>
                </div>
              )}
              <div className="boot-pop-fact">
                <span className="boot-pop-fact-label">{zh ? "时间" : "Local time"}</span>
                <span className="boot-pop-fact-value">{data.time}</span>
              </div>
            </div>
          </>
        )}

        <div className="boot-pop-foot">
          <span className="boot-pop-bars" aria-hidden>
            <i /><i /><i /><i /><i />
          </span>
          <span>{zh ? "点击任意位置立即开始聆听" : "Tap anywhere to skip and start listening"}</span>
        </div>
      </div>
    </div>
  );
}
