/* Spoken boot announcement: personality-driven welcome with live data from
   the boot report, device location, weather and local clock. Pure builder so
   it can be tested without a browser or TTS engine. */

export interface BootModuleStatus {
  label: string;
  state: string; // "ok" | "degraded" | "error" | "pending" | "running"
}

export interface BootLocationInfo {
  city?: string;
  region?: string;
  country?: string;
}

export interface BootWeatherInfo {
  temp: number;
  condition?: string;
  rain?: number; // percent chance
}

export interface BootGreetingInput {
  now: Date;
  master?: string;
  lang?: "en" | "zh";
  modules: BootModuleStatus[];
  location?: BootLocationInfo | null;
  weather?: BootWeatherInfo | null;
  variant?: number;
}

export const BOOT_VARIANT_COUNT = 3;
export const BOOT_VARIANT_KEY = "rooki.boot.variant";

export function parseBootReport(raw: string | null | undefined): BootModuleStatus[] | null {
  if (!raw) return null;
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    const out = arr
      .map((x) => ({
        label: String((x as { label?: unknown })?.label ?? "").trim(),
        state: String((x as { state?: unknown })?.state ?? "").trim(),
      }))
      .filter((x) => x.label && x.state);
    return out.length ? out : null;
  } catch {
    return null;
  }
}

/* Turn a loader label like "STT — TINYASR" into something a voice can say
   naturally, without hardcoding any module names. */
export function spokenModuleName(label: string): string {
  const cleaned = label
    .replace(/[—–|]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((w) => {
      if (!/^[A-Z0-9]+$/.test(w) || w.length <= 4) return w;
      if (w.endsWith("ASR") && w.length > 3) return `${w[0]}${w.slice(1, -3).toLowerCase()}ASR`;
      return `${w[0]}${w.slice(1).toLowerCase()}`;
    })
    .join(" ");
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"];
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function timePeriod(hour: number): "morning" | "afternoon" | "evening" | "night" {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 21) return "evening";
  return "night";
}

function tempMood(temp: number): string {
  if (temp <= 12) return "chilly";
  if (temp <= 20) return "cool";
  if (temp <= 27) return "pleasant";
  if (temp <= 32) return "warm";
  return "hot";
}

function locationLine(
  period: ReturnType<typeof timePeriod>,
  place: string,
  weather: BootWeatherInfo | null | undefined
): string {
  if (!weather || !Number.isFinite(weather.temp)) {
    if (period === "evening") return `It's a quiet evening in ${place}.`;
    if (period === "night") return `You're in ${place} right now.`;
    if (period === "afternoon") return `You're in ${place} this afternoon.`;
    return `You're in ${place} today.`;
  }
  const temp = Math.round(weather.temp);
  const mood = tempMood(temp);
  const cond = (weather.condition || "").trim().toLowerCase();
  const condOk = cond && cond !== "unknown";
  const condPhrase = condOk ? ` and ${cond}` : "";
  const rainPct = Math.round(weather.rain ?? 0);
  const rainRelevant = rainPct >= 40;
  const condRain = /rain|drizzle|shower|storm/.test(cond);
  const rainPhrase = !rainRelevant
    ? ""
    : condRain
      ? ", and rain likely later"
      : `, with about a ${rainPct} percent chance of rain later`;

  if (period === "morning") return `You're in ${place} today, and it's a ${mood} ${temp} degrees${condPhrase}${rainPhrase}.`;
  if (period === "afternoon") return `It's a ${mood} afternoon in ${place}, around ${temp} degrees${condPhrase}${rainPhrase}.`;
  if (period === "evening") return `It's a ${mood} evening in ${place}, with temperatures around ${temp} degrees${condPhrase}${rainPhrase}.`;
  return `It's around ${temp} degrees in ${place} right now${condPhrase}${rainPhrase}.`;
}

const CLOSINGS: Record<ReturnType<typeof timePeriod>, string[]> = {
  morning: ["So, what are we getting into today?", "What's the plan for today?", "Where do we start?"],
  afternoon: ["Ready when you are.", "What are we working on?", "So, what's next?"],
  evening: ["We've got time. What's the plan?", "What's on your mind tonight?", "How do you want to spend the evening?"],
  night: ["What's on your mind?", "I'm right here. What do you need?", "Still up? What are we doing?"],
};

export function buildBootAnnouncement(input: BootGreetingInput): string {
  const now = input.now;
  const master = input.master || "Master";
  const zh = input.lang === "zh";
  const hour = now.getHours();
  const period = timePeriod(hour);
  const variant = Math.abs(Math.floor(input.variant ?? 0)) % BOOT_VARIANT_COUNT;

  const modules = input.modules.filter((m) => m && m.label);
  const names = modules.map((m) => spokenModuleName(m.label)).filter(Boolean);
  const ok = modules.filter((m) => m.state === "ok");
  const bad = modules.filter((m) => m.state !== "ok");
  const allOk = modules.length > 0 && bad.length === 0;
  const numWord = NUMBER_WORDS[modules.length] ?? String(modules.length);
  const time = now.toLocaleTimeString(zh ? "zh-CN" : "en-US", { hour: "numeric", minute: "2-digit", hour12: true });

  const loc = input.location;
  const place = loc ? [loc.city, loc.region].filter(Boolean).join(", ") || loc.country || "" : "";
  const weather = place ? input.weather : null;

  if (zh) {
    const greet = period === "morning" ? "早上好" : period === "afternoon" ? "下午好" : period === "evening" ? "晚上好" : "嘿";
    let status: string;
    if (allOk) {
      status = `一切就绪，${numWord} 个模块全部在线：${joinNames(names)}。`;
    } else if (bad.length) {
      const badText = bad
        .map((m) => `${spokenModuleName(m.label)}${m.state === "degraded" ? "还在预热" : "没有启动"}`)
        .join("，");
      const okText = ok.length ? `${joinNames(ok.map((m) => spokenModuleName(m.label)))}在线，但` : "";
      status = `${okText}${badText}。`;
    } else {
      status = "系统已就绪。";
    }
    const locText = place
      ? weather && Number.isFinite(weather.temp)
        ? `你现在在${place}，气温大约${Math.round(weather.temp)}度${(weather.rain ?? 0) >= 40 ? "，之后可能下雨" : ""}。`
        : `你现在在${place}。`
      : "";
    return `${greet}，${master}。${status}${locText}现在是${time}。${CLOSINGS[period][variant]}`;
  }

  let greeting: string;
  if (period === "morning") greeting = `Good morning, ${master}.`;
  else if (period === "afternoon") greeting = `Good afternoon, ${master}.`;
  else if (period === "evening") greeting = `Good evening, ${master}.`;
  else greeting = `Hey, ${master}.`;

  let status: string;
  if (allOk) {
    const noun = modules.length === 1 ? "system" : "systems";
    const allVariants = [
      `We're all set. ${cap(numWord)} ${noun} are up and running — ${joinNames(names)}.`,
      `Everything's online and looking good. ${joinNames(names)} are all ready to go.`,
      `Rooki's awake and everything's running smoothly. ${joinNames(names)} are all online.`,
    ];
    status = allVariants[variant];
  } else if (bad.length) {
    const badPhrases = bad
      .map((m) => {
        const n = spokenModuleName(m.label);
        return m.state === "degraded" ? `${n} is still warming up in the background` : `${n} didn't come up properly`;
      })
      .join(" and ");
    if (ok.length) {
      const okNames = ok.map((m) => spokenModuleName(m.label));
      status = `${cap(joinNames(okNames))} ${ok.length === 1 ? "is" : "are"} online, but ${badPhrases}.`;
    } else {
      status = `${cap(badPhrases)}.`;
    }
  } else {
    status = "I'm awake and ready.";
  }

  const parts = [greeting, status];
  if (place) parts.push(locationLine(period, place, weather));
  parts.push(
    (period === "evening" || period === "night") && variant === 1 ? `It's already ${time}.` : `It's ${time}.`
  );
  parts.push(CLOSINGS[period][variant]);
  return parts.join(" ");
}
