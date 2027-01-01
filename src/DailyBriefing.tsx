/* ROOKI Daily Briefing — first login of day experience */

import { useState, useEffect } from "react";

export interface BriefingData {
  greeting: string;
  period: string;
  weather: WeatherData | null;
  schedule: ScheduleSummary | null;
  systemStatus: SystemStatusItem[];
  horoscope: string | null;
}

export interface WeatherData {
  temp: number;
  condition: string;
  rain: number;
  location: string;
  high: number;
  low: number;
}

export interface ScheduleSummary {
  total: number;
  important: { title: string; time: string }[];
}

export interface SystemStatusItem {
  name: string;
  status: "live" | "offline" | "degraded";
}

const BRIEFING_DATE_KEY = "rooki.briefingDate";

export function getLocalDateString(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function isFirstLoginToday(): boolean {
  const last = localStorage.getItem(BRIEFING_DATE_KEY);
  const today = getLocalDateString();
  return last !== today;
}

export function markBriefingShown(): void {
  localStorage.setItem(BRIEFING_DATE_KEY, getLocalDateString());
}

export function getTimeGreeting(hour = new Date().getHours()): { text: string; period: string } {
  if (hour >= 5 && hour < 12) return { text: "Good morning", period: "MORNING" };
  if (hour >= 12 && hour < 17) return { text: "Good afternoon", period: "AFTERNOON" };
  if (hour >= 17 && hour < 21) return { text: "Good evening", period: "EVENING" };
  return { text: "Hey", period: "NIGHT" };
}

export interface BootAnnouncementInput {
  now: Date;
  master: string;
  lang?: "en" | "zh";
  checks: { ui: boolean; stt: boolean; tts: boolean };
  location?: string | null;
  weather?: WeatherData | null;
}

/* Spoken line played when the app screen takes over from the boot loader:
   time-of-day greeting with the master's name, the three loaded modules,
   live location, weather and the time. */
export function buildBootAnnouncement(input: BootAnnouncementInput): string {
  const { now, master, checks, location, weather } = input;
  const zh = input.lang === "zh";
  const h = now.getHours();
  const enGreeting =
    h >= 5 && h < 12 ? "Good morning" : h >= 12 && h < 17 ? "Good afternoon" : h >= 17 && h < 21 ? "Good evening" : "Hey";
  const zhGreeting =
    h >= 5 && h < 12 ? "早上好" : h >= 12 && h < 17 ? "下午好" : h >= 17 && h < 21 ? "晚上好" : "嘿";
  const parts: string[] = [
    zh ? `${zhGreeting}，${master}。` : `${h >= 5 && h < 21 ? `${enGreeting}, ${master}` : `Hey ${master}`}.`,
  ];

  const modules: Array<[string, boolean]> = zh
    ? [["界面核心", checks.ui], ["语音识别", checks.stt], ["语音输出", checks.tts]]
    : [["UI core", checks.ui], ["STT", checks.stt], ["voice out", checks.tts]];
  if (zh) {
    parts.push(`系统状态：${modules.map(([n, ok]) => `${n}${ok ? "已启动" : "未就绪"}`).join("，")}。`);
  } else if (checks.ui && checks.stt && checks.tts) {
    parts.push("System status: all loaded modules are active — UI core, STT, and voice out.");
  } else {
    parts.push(`System status: ${modules.map(([n, ok]) => `${n} ${ok ? "active" : "not ready"}`).join(", ")}.`);
  }

  parts.push(
    location
      ? zh ? `当前位置：${location}。` : `Current location: ${location}.`
      : zh ? "当前无法获取定位。" : "Current location is unavailable right now."
  );

  if (weather) {
    const rain = weather.rain > 0 ? (zh ? `，降雨概率 ${weather.rain}%` : `, ${weather.rain} percent chance of rain`) : "";
    parts.push(
      zh
        ? `天气：${weather.location} ${weather.temp} 度，${weather.condition}，最高 ${weather.high} 度，最低 ${weather.low} 度${rain}。`
        : `Weather in ${weather.location}: ${weather.temp} degrees, ${weather.condition}, high ${weather.high}, low ${weather.low}${rain}.`
    );
  } else {
    parts.push(zh ? "天气暂时无法获取。" : "Weather is unavailable right now.");
  }

  const time = now.toLocaleTimeString(zh ? "zh-CN" : "en-US", { hour: "numeric", minute: "2-digit" });
  parts.push(zh ? `现在时间是 ${time}。` : `The time is ${time}.`);
  return parts.join(" ");
}

interface DailyBriefingProps {
  data: BriefingData;
  onDismiss: () => void;
}

export default function DailyBriefing({ data, onDismiss }: DailyBriefingProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));
  }, []);

  return (
    <div className={`daily-briefing${visible ? " visible" : ""}`}>
      <div className="briefing-card">
        <header className="briefing-head">
          <span className="briefing-greeting">{data.greeting}</span>
          <span className="briefing-period">{data.period}</span>
        </header>

        {data.weather && (
          <div className="briefing-weather">
            <span className="weather-loc">{data.weather.location}</span>
            <span className="weather-temp">{data.weather.temp}°C</span>
            <span className="weather-cond">{data.weather.condition}</span>
            {data.weather.rain > 0 && (
              <span className="weather-rain">Rain {data.weather.rain}%</span>
            )}
          </div>
        )}

        {data.schedule && data.schedule.total > 0 && (
          <div className="briefing-schedule">
            <span className="schedule-count">
              {data.schedule.total} {data.schedule.total === 1 ? "event" : "events"} today
            </span>
            {data.schedule.important.slice(0, 2).map((evt, i) => (
              <span key={i} className="schedule-item">
                {evt.time} · {evt.title}
              </span>
            ))}
          </div>
        )}

        {data.systemStatus.length > 0 && (
          <div className="briefing-status">
            {data.systemStatus.map((s, i) => (
              <span key={i} className={`status-pill ${s.status}`}>
                <i className="status-dot" />
                {s.name}
              </span>
            ))}
          </div>
        )}

        {data.horoscope && (
          <p className="briefing-horoscope">{data.horoscope}</p>
        )}

        <button className="briefing-dismiss" onClick={onDismiss}>
          Continue
        </button>
      </div>
    </div>
  );
}
