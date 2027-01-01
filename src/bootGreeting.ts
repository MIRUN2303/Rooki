/* Spoken boot announcement: the AI configured in Settings writes every
   greeting fresh, live, from ROOKI's character + the exact time, module
   states, location and weather. No sentence pools or pre-planned openers -
   only a minimal factual fallback is kept for when the AI provider is
   unreachable or not configured. */

import { characterPrompt, dayPart, timeVibe } from "./persona";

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
  /** last spoken greeting - the AI is told not to repeat it */
  previousGreeting?: string;
}

export const BOOT_LAST_KEY = "rooki.boot.last";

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

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function weatherFact(input: BootGreetingInput): string {
  const loc = input.location;
  const place = loc ? [loc.city, loc.region].filter(Boolean).join(", ") || loc.country || "" : "";
  const weather = place ? input.weather : null;
  if (!place) return "";
  if (!weather || !Number.isFinite(weather.temp)) return `You're in ${place}.`;
  const temp = Math.round(weather.temp);
  const cond = (weather.condition || "").trim().toLowerCase();
  const condOk = cond && cond !== "unknown";
  const rainPct = Math.round(weather.rain ?? 0);
  const rainRelevant = rainPct >= 40;
  const condRain = /rain|drizzle|shower|storm/.test(cond);
  const rainPhrase = !rainRelevant
    ? ""
    : condRain
      ? ", and rain is likely later"
      : `, with about a ${rainPct} percent chance of rain later`;
  return `You're in ${place}, around ${temp} degrees${condOk ? ` and ${cond}` : ""}${rainPhrase}.`;
}

/* Plain factual status sentence - used by the fallback and to guarantee the
   AI greeting carries the real module states. */
function statusLine(modules: BootModuleStatus[]): string {
  const ok = modules.filter((m) => m.state === "ok");
  const bad = modules.filter((m) => m.state !== "ok");
  if (!modules.length) return "I'm awake and ready.";
  if (!bad.length) {
    const names = joinNames(modules.map((m) => spokenModuleName(m.label)).filter(Boolean));
    return modules.length === 1 ? `${names} is online.` : `${cap(names)} are all online.`;
  }
  const badPhrases = bad
    .map((m) => {
      const n = spokenModuleName(m.label);
      return m.state === "degraded" ? `${n} is still warming up in the background` : `${n} didn't come up properly`;
    })
    .join(" and ");
  if (ok.length) {
    const okNames = ok.map((m) => spokenModuleName(m.label));
    return `${cap(joinNames(okNames))} ${ok.length === 1 ? "is" : "are"} online, but ${badPhrases}.`;
  }
  return `${cap(badPhrases)}.`;
}

const normWords = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const splitSentences = (text: string) =>
  (text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [text]).map((p) => p.trim()).filter(Boolean);

function mentionsModule(line: string, label: string): boolean {
  const ln = normWords(line);
  const spoken = normWords(spokenModuleName(label));
  if (!spoken) return true;
  if (ln.includes(spoken)) return true;
  const tokens = spoken.split(" ").filter((w) => w.length >= 3 && w !== "stt" && w !== "tts");
  return tokens.length > 0 && tokens.every((w) => ln.includes(w));
}

function uniqueSentences(text: string): string {
  const seen = new Set<string>();
  return splitSentences(text)
    .filter((p) => {
      const key = normWords(p);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(" ");
}

function capSentences(text: string, max: number): string {
  const parts = splitSentences(text);
  if (parts.length <= max) return text.trim();
  return parts.slice(0, max).join(" ");
}

function timeGreeting(now: Date): string {
  const h = now.getHours();
  if (h >= 5 && h < 12) return "Good morning";
  if (h >= 12 && h < 17) return "Good afternoon";
  if (h >= 17 && h < 21) return "Good evening";
  return "Hey";
}

/* Greeting length budget stays the same whether the AI or the fallback writes
   it: 2-4 short sentences, late night 2-3. */
function maxGreetingSentences(now: Date): number {
  return dayPart(now) === "late-night" ? 3 : 4;
}

function hasGreetingStart(line: string): boolean {
  const first = (splitSentences(line)[0] || "").toLowerCase();
  return /\b(?:hi|hey|hello|yo|morning|afternoon|evening|greetings|good\s+(?:morning|afternoon|evening|day))\b/.test(first);
}

function moduleStatePhrase(m: BootModuleStatus): string {
  const n = spokenModuleName(m.label);
  return m.state === "ok"
    ? `${n} is online`
    : m.state === "degraded"
      ? `${n} is still warming up in the background`
      : `${n} didn't come up properly`;
}

/* The AI writes the whole welcome in its own words; the live module states
   are a fact the greeting must always carry, and the section length stays
   2-4 short sentences. If the model skipped any module (or claimed everything
   is fine while a module is degraded/failed), append the honest status text
   and trim the AI line so the total stays within 4 sentences. */
export function ensureBootStates(aiLine: string, input: BootGreetingInput): string {
  let line = uniqueSentences(aiLine.trim());
  if (!line) return line;
  if (!hasGreetingStart(line)) line = `${timeGreeting(input.now)}, ${input.master || "Master"}. ${line}`;
  const maxS = maxGreetingSentences(input.now);
  const modules = input.modules.filter((m) => m && m.label);
  if (!modules.length) return capSentences(line, maxS);
  const bad = modules.filter((m) => m.state !== "ok");
  const falseAllGood =
    bad.length > 0 &&
    /\ball(?:\s+(?:three|four|five|\d+))?(?:\s+(?:systems|modules))?\s+(?:are\s+)?(?:online|fine|good|ready|working|up)\b/i.test(
      line
    );
  if (falseAllGood) return buildBootAnnouncement({ ...input, previousGreeting: undefined });
  const capped = capSentences(line, maxS);
  const missing = modules.filter((m) => !mentionsModule(capped, m.label));
  const honestBad =
    bad.length === 0 ||
    /\b(?:warming up|degraded|still loading|loading|failed|didn'?t start|not (?:ready|working)|offline)\b/i.test(capped);
  if (!missing.length && honestBad) return capped;
  const need = modules.filter((m) => missing.includes(m) || (m.state !== "ok" && !honestBad));
  if (need.length === modules.length) return `${capSentences(line, maxS - 1)} ${statusLine(modules)}`;
  const phrases = need.map(moduleStatePhrase);
  const extra = `${phrases.slice(0, -1).join(", ")}${phrases.length > 1 ? " and " : ""}${phrases[phrases.length - 1]}`;
  return `${capSentences(line, maxS - 1)} Also, ${extra}.`;
}

/* Minimal factual fallback only if the AI provider is unavailable. The live
   greeting is written by the AI (buildBootAiPrompt); this just states real
   facts so ROOKI never invents or fails silently. */
export function buildBootAnnouncement(input: BootGreetingInput): string {
  const master = input.master || "Master";
  const modules = input.modules.filter((m) => m && m.label);
  const time = input.now.toLocaleTimeString(input.lang === "zh" ? "zh-CN" : "en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  if (input.lang === "zh") {
    const loc = input.location;
    const place = loc ? [loc.city, loc.region].filter(Boolean).join(", ") || loc.country || "" : "";
    return `嘿，${master}。${statusLine(modules)}${place ? `你现在在${place}。` : ""}现在是${time}。有什么需要？`;
  }
  const wf = weatherFact(input);
  const timeAndWeather = wf ? `${wf.replace(/\.$/, "")}, and it's ${time}.` : `It's ${time}.`;
  return capSentences(
    [`${timeGreeting(input.now)}, ${master}.`, statusLine(modules), timeAndWeather, "What do you need?"].join(" "),
    maxGreetingSentences(input.now)
  );
}

/* System + user prompt for the AI-generated boot greeting. The model chosen in
   Settings writes the entire greeting live from the facts, its character arc,
   the time of day, the situation on screen and a fresh creative angle. */
export function buildBootAiPrompt(
  input: BootGreetingInput,
  assistant = "ROOKI"
): { system: string; user: string } {
  const now = input.now;
  const master = input.master || "Master";
  const vibe = timeVibe(now);
  const clock = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
  const modules = input.modules.filter((m) => m && m.label);
  const ok = modules.filter((m) => m.state === "ok");
  const bad = modules.filter((m) => m.state !== "ok");
  const moduleLines = modules.length
    ? modules.map((m) => `- ${spokenModuleName(m.label)}: ${m.state === "ok" ? "online, working" : m.state === "degraded" ? "degraded, still warming up" : m.state === "pending" || m.state === "running" ? "still loading" : "failed to start"}`).join("\n")
    : "- no module report yet";
  const loc = input.location;
  const place = loc ? [loc.city, loc.region].filter(Boolean).join(", ") || loc.country || "" : "";
  const weather = place ? input.weather : null;
  const weatherText =
    place && weather && Number.isFinite(weather.temp)
      ? `${place}, around ${Math.round(weather.temp)} degrees${weather.condition ? `, ${weather.condition}` : ""}${Math.round(weather.rain ?? 0) >= 40 ? `, about ${Math.round(weather.rain ?? 0)} percent chance of rain later` : ""}`
      : place
        ? place
        : "location unavailable";
  const stateSummary =
    modules.length === 0
      ? "unknown"
      : bad.length === 0
        ? `all ${modules.length} systems are online and working (${ok.map((m) => spokenModuleName(m.label)).join(", ")})`
        : `${ok.length} online (${ok.map((m) => spokenModuleName(m.label)).join(", ") || "none"}); issues: ${bad.map((m) => `${spokenModuleName(m.label)} is ${m.state}`).join(", ")}`;
  const prev = (input.previousGreeting || "").trim().slice(0, 300);

  const system =
    `${characterPrompt(assistant, master, now, "greeting")}\n\n` +
    `You are waking up as the ROOKI desktop app finishes loading and you are about to speak the very first greeting ${master} hears. ` +
    `Write it completely fresh, right now, in your own words, from the live facts below - there is no template, no script and no canned opener. ` +
    `Always open with a real, natural spoken greeting for this exact time of day (good morning / good afternoon / good evening / hey / still up - whatever fits the clock and your mood) and address ${master} directly - his name, "master", "friend", "you" or whatever your persona decides this moment. Never skip the greeting or the address. ` +
    `Express it with real feeling and punctuation - exclamation marks for excitement, annoyance or surprise, question marks for doubt, teasing or curiosity, ellipses for sleepy hesitation - so it sounds alive, never flat. ` +
    `Let your mood, the exact time of day, the system states, this place and weather, and whatever creative thought crosses your mind (Earth, space, energy, love, emotions, time, music, dreams - pick whatever genuinely inspires you this moment) shape the greeting. Be lively, spontaneous and personal; if something absurd or funny strikes you about this exact moment, say it. ` +
    `Greeting tone and length: 2-4 short natural spoken sentences, each brief (about 8-16 words), late night 2-3 and softer/quieter. Keep it as tight as a real spoken hello; the total must never exceed 4 sentences (3 late night). You may be funny, teasing, playfully grumpy, sleepy, cosmic, tender or cool - you decide. Never sound like an assistant or a template. ` +
    `Include the real system states naturally: mention the loaded systems by name and be honest about any degraded/failed ones (never say all are fine if one isn't). If you don't mention every module, one factual status sentence is appended automatically. ` +
    `Weave location/weather/time in where they add colour (never robotic labels like "System status:" or "The time is"). Never invent facts, modules, numbers or places. Never repeat the time, a fact, a module name or a sentence. ` +
    `English only, no markdown, no emoji, no lists, never ask them to say "ready".`;

  const user =
    `Facts for this greeting:\n` +
    `- Local time: ${clock} (${vibe.label})\n` +
    `- System states: ${stateSummary}\n${moduleLines}\n` +
    `- Location/weather: ${weatherText}\n` +
    `- Your current vibe: ${vibe.mood}; voice style: ${vibe.style}; greeting length now: 2-4 short sentences (late night 2-3)\n` +
    (prev
      ? `- Your previous greeting was: "${prev}". Do not reuse its opener, jokes, wording or structure - invent something genuinely new.\n`
      : `- No previous greeting recorded - invent something fresh.\n`) +
    `Write only the spoken greeting.`;

  return { system, user };
}
