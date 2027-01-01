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
  day: string;
  date: string;
  pending?: boolean;
}

function moduleStateLabel(state: string, zh: boolean): string {
  if (state === "ok") return zh ? "已就绪" : "Ready";
  if (state === "degraded") return zh ? "预热中" : "Warming up";
  if (state === "error") return zh ? "未启动" : "Failed";
  return state;
}

function Tick() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Cross() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export default function BootGreetingPopup({
  data,
  onClose,
  locked = false,
}: {
  data: BootGreetingPopupData | null;
  onClose: () => void;
  locked?: boolean;
}) {
  const zh = data?.lang === "zh";
  const body = data
    ? data.line
        .slice(data.greeting.length)
        .replace(/^[.!。,\s]+/, "")
        .trim()
    : "";
  const allOk = !!data && data.modules.length > 0 && data.modules.every((m) => m.state === "ok");
  const badNames = data
    ? data.modules.filter((m) => m.state !== "ok").map((m) => m.label)
    : [];

  useEffect(() => {
    if (locked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter" || e.key === " ") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, locked]);

  return (
    <div
      className={`boot-pop${locked ? " locked" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={zh ? "ROOKI 欢迎" : "ROOKI welcome"}
      onClick={locked ? undefined : onClose}
    >
      <div className="boot-pop-grid" aria-hidden />
      <div className="boot-pop-scan" aria-hidden />
      <div className="boot-pop-aura a1" aria-hidden />
      <div className="boot-pop-aura a2" aria-hidden />
      <div className="boot-pop-card">
        <span className="boot-pop-corner tl" aria-hidden />
        <span className="boot-pop-corner tr" aria-hidden />
        <span className="boot-pop-corner bl" aria-hidden />
        <span className="boot-pop-corner br" aria-hidden />

        <div className="boot-pop-head">
          <div className="boot-pop-brand">
            <i className="boot-pop-pulse" />
            <span>ROOKI</span>
            <em>{zh ? "启动界面" : "BOOT INTERFACE"}</em>
          </div>
          <button
            className="boot-pop-x"
            type="button"
            disabled={locked}
            aria-label={zh ? "跳过并开始聆听" : "Skip and start listening"}
            title={zh ? "跳过" : "Skip"}
            onClick={locked ? undefined : onClose}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
              <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {!data ? (
          <div className="boot-pop-wait">
            <div className="boot-pop-orb" />
            <span>{zh ? "正在唤醒…" : "Initializing interface…"}</span>
          </div>
        ) : (
          <>
            <div className="boot-pop-hero">
              <div className="boot-pop-kicker">
                <span>{zh ? "欢迎回来" : "WELCOME BACK"}</span>
                <i aria-hidden />
                <span>{zh ? "系统已连接" : "SYSTEMS LINKED"}</span>
              </div>
              <h1 className="boot-pop-greet">{data.greeting}</h1>
              {body && <p className="boot-pop-line">{body}</p>}
              {data.location && (
                <div className="boot-pop-loc">
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
                    <path d="M8 14.2s4.4-4.2 4.4-7.6A4.4 4.4 0 0 0 3.6 6.6c0 3.4 4.4 7.6 4.4 7.6z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                    <circle cx="8" cy="6.4" r="1.5" stroke="currentColor" strokeWidth="1.3" />
                  </svg>
                  <span>{data.location}</span>
                </div>
              )}
            </div>

            <div className="boot-pop-tiles">
              <div className={`boot-pop-tile weather${data.weather ? "" : " empty"}`}>
                <div className="boot-pop-tile-top">
                  <span className="boot-pop-tile-label">{zh ? "天气" : "Weather"}</span>
                  <span className="boot-pop-tile-idx">01</span>
                </div>
                {data.weather ? (
                  <>
                    <div className="boot-pop-tile-main">{Math.round(data.weather.temp)}°C</div>
                    <div className="boot-pop-tile-cond">{data.weather.condition || "—"}</div>
                    <div className="boot-pop-tile-foot">
                      <span>{zh ? "最高" : "HIGH"} {Math.round(data.weather.high)}°</span>
                      <span>{zh ? "最低" : "LOW"} {Math.round(data.weather.low)}°</span>
                      {data.weather.rain >= 40 && <span className="hot">{zh ? "降雨" : "RAIN"} {Math.round(data.weather.rain)}%</span>}
                    </div>
                  </>
                ) : data.pending ? (
                  <>
                    <div className="boot-pop-tile-main">…</div>
                    <div className="boot-pop-tile-cond">{zh ? "正在获取天气" : "Fetching weather"}</div>
                  </>
                ) : (
                  <>
                    <div className="boot-pop-tile-main">—</div>
                    <div className="boot-pop-tile-cond">{zh ? "暂不可用" : "Unavailable"}</div>
                  </>
                )}
              </div>

              <div className="boot-pop-tile time">
                <div className="boot-pop-tile-top">
                  <span className="boot-pop-tile-label">{zh ? "当地时间" : "Local time"}</span>
                  <span className="boot-pop-tile-idx">02</span>
                </div>
                <div className="boot-pop-tile-main">{data.time.replace(/\s?[AP]M$/i, "")}</div>
                <div className="boot-pop-tile-cond">{/PM/i.test(data.time) ? "PM" : "AM"}</div>
                <div className="boot-pop-tile-day">{data.day}</div>
                <div className="boot-pop-tile-foot">
                  <span>{data.date}</span>
                </div>
              </div>
            </div>

            <div className={`boot-pop-status${allOk ? " ok" : " bad"}`}>
              <div className="boot-pop-status-badge">{allOk ? <Tick /> : <Cross />}</div>
              <div className="boot-pop-status-body">
                <div className="boot-pop-status-title">
                  {allOk
                    ? zh
                      ? "所有系统正常"
                      : "All systems operational"
                    : zh
                      ? "部分系统需要注意"
                      : "Some systems need attention"}
                </div>
                <div className="boot-pop-status-sub">
                  {allOk
                    ? zh
                      ? `${data.modules.length} 个模块在线`
                      : `${data.modules.length} ${data.modules.length === 1 ? "module" : "modules"} online and ready`
                    : badNames.join(" · ")}
                </div>
                <ul className="boot-pop-mods">
                  {data.modules.map((m, i) => (
                    <li key={`${m.label}-${i}`} data-state={m.state}>
                      <i className="boot-pop-mod-ico">{m.state === "ok" ? <Tick /> : <Cross />}</i>
                      <span>{m.label}</span>
                      <em>{moduleStateLabel(m.state, zh)}</em>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </>
        )}

        <div className="boot-pop-foot">
          <span className="boot-pop-bars" aria-hidden>
            <i /><i /><i /><i /><i />
          </span>
          <span>
            {locked
              ? zh
                ? "ROOKI 正在讲话…"
                : "ROOKI is speaking — please wait…"
              : zh
                ? "点击任意位置立即开始聆听"
                : "Tap anywhere to start listening"}
          </span>
        </div>
      </div>
    </div>
  );
}
