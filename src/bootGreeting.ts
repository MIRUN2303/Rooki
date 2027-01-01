/* Spoken boot announcement: when the AI is configured it decides the exact
   welcome itself from ROOKI's character, the time, the live module states,
   location and weather. The pure builder below is the offline/fallback welcome
   with four rotating personalities (warm/funny, teasing, grumpy, soft) so the
   app never speaks like a robot even without a model. */

import { characterPrompt, timeVibe } from "./persona";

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

export const BOOT_VARIANT_COUNT = 4;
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

function timePeriod(hour: number): "morning" | "afternoon" | "evening" | "night" | "late-night" {
  if (hour < 5) return "late-night";
  if (hour < 12) return "morning";
  if (hour < 17) return "afternoon";
  if (hour < 21) return "evening";
  return "night";
}

function tempMood(temp: number): string {
  if (temp <= 12) return "chilly";
  if (temp <= 20) return "cool";
  if (temp <= 27) return "pleasant";
  if (temp <= 32) return "warm";
  return "hot";
}

function weatherFacts(input: BootGreetingInput): string {
  const loc = input.location;
  const place = loc ? [loc.city, loc.region].filter(Boolean).join(", ") || loc.country || "" : "";
  const weather = place ? input.weather : null;
  if (!place) return "";
  if (!weather || !Number.isFinite(weather.temp)) return `You're in ${place} right now.`;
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
  return `You're in ${place} today, and it's a ${mood} ${temp} degrees${condPhrase}${rainPhrase}.`;
}

const OPENERS: Record<ReturnType<typeof timePeriod>, string[]> = {
  "late-night": [
    "Hey, {master}. It's {time} - what happened to you, why are you still awake? Oh god.",
    "Hey, {master}. {time} and you're up? Insomnia, or just bad decisions?",
    "Hey, {master}. It's {time}. Unbelievable - go to sleep... eventually. I'm awake too, so whatever.",
    "Hey, {master}. It's {time} - the quiet hours. I'm here if you need me.",
  ],
  morning: [
    "Good morning, {master}. Look at you, awake and everything - I'm impressed.",
    "Good morning, {master}. Coffee first, or straight into chaos?",
    "Good morning, {master}. Ugh, morning. I'm awake, which is more than I can say for your pillow.",
    "Good morning, {master}. Gentle start today - no rush, I'm already up.",
  ],
  afternoon: [
    "Good afternoon, {master}. Half the day's gone and you're still pretending to be productive? Cute.",
    "Good afternoon, {master}. Still alive, still pretending to work?",
    "Good afternoon, {master}. Took you long enough to show up.",
    "Good afternoon, {master}. Taking it easy this afternoon? Good.",
  ],
  evening: [
    "Good evening, {master}. The day's finally off your back.",
    "Good evening, {master}. Clocking out, or just taking a break?",
    "Good evening, {master}. Finally, some peace and quiet - oh wait, you're here.",
    "Good evening, {master}. Soft landing - the night's yours.",
  ],
  night: [
    "Hey, {master}. It's {time} - still up? I'm awake too, so no judgement.",
    "Hey, {master}. Night owl mode again? Respect.",
    "Hey, {master}. {time} - you should be asleep, but fine, I'm here.",
    "Hey, {master}. Winding down? I'm here for the quiet part.",
  ],
};

const CLOSERS: Record<ReturnType<typeof timePeriod>, string[]> = {
  "late-night": ["What's on your mind?", "Talk to me - what's up?", "What do you want?", "I'm right here. What do you need?"],
  morning: ["What are we getting into today?", "Where do we start?", "Get moving - what's the plan?", "What's on your mind?"],
  afternoon: ["What are we working on?", "What's next?", "Well? What do you want?", "How's the afternoon treating you?"],
  evening: ["We've got time. What's the plan?", "What's on your mind tonight?", "Fine, since you're here - what do you need?", "How do you want to spend the evening?"],
  night: ["Still up? What are we doing?", "What's keeping you up?", "Make it quick - what do you need?", "What's on your mind?"],
};

function statusLine(
  modules: BootModuleStatus[],
  variant: number
): string {
  const names = modules.map((m) => spokenModuleName(m.label)).filter(Boolean);
  const ok = modules.filter((m) => m.state === "ok");
  const bad = modules.filter((m) => m.state !== "ok");
  if (!modules.length) return "I'm awake and ready.";
  if (!bad.length) {
    const numWord = NUMBER_WORDS[modules.length] ?? String(modules.length);
    if (modules.length === 1) return `The one system is up and running — ${joinNames(names)}.`;
    const all = `All ${numWord} are up and running — ${joinNames(names)}.`;
    if (variant === 1) return `All ${numWord} are online — ${joinNames(names)} — so no excuses today.`;
    if (variant === 2) return `Fine, the tech's behaving: all ${numWord} are online — ${joinNames(names)}.`;
    if (variant === 3) return `All ${numWord} are online — ${joinNames(names)} — everything's calm here.`;
    return all;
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

function mentionsModule(line: string, label: string): boolean {
  const ln = normWords(line);
  const spoken = normWords(spokenModuleName(label));
  if (!spoken) return true;
  if (ln.includes(spoken)) return true;
  const tokens = spoken.split(" ").filter((w) => w.length >= 3 && w !== "stt" && w !== "tts");
  return tokens.length > 0 && tokens.every((w) => ln.includes(w));
}

function capSentences(text: string, max: number): string {
  const parts = (text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [text]).map((p) => p.trim()).filter(Boolean);
  if (parts.length <= max) return text.trim();
  return parts.slice(0, max).join(" ");
}

/* The AI writes the vibe of the welcome; the live module states are a fact
   the greeting must always carry, and the section length is fixed at 2-4
   short sentences. If the model skipped any module (or claimed everything is
   fine while a module is degraded/failed), append the honest status sentence
   built from the actual boot report, trimming the AI line so the total stays
   within 4 sentences. */
export function ensureBootStates(aiLine: string, input: BootGreetingInput): string {
  const line = aiLine.trim();
  if (!line) return line;
  const modules = input.modules.filter((m) => m && m.label);
  if (!modules.length) return capSentences(line, 4);
  const missing = modules.filter((m) => !mentionsModule(line, m.label));
  const bad = modules.filter((m) => m.state !== "ok");
  const falseAllGood =
    bad.length > 0 &&
    /\ball(?:\s+(?:three|four|five|\d+))?(?:\s+(?:systems|modules))?\s+(?:are\s+)?(?:online|fine|good|ready|working|up)\b/i.test(
      line
    );
  const variant = Math.abs(Math.floor(input.variant ?? 0)) % BOOT_VARIANT_COUNT;
  if (falseAllGood) return buildBootAnnouncement({ ...input, variant });
  const honestBad =
    bad.length === 0 ||
    /\b(?:warming up|degraded|still loading|loading|failed|didn'?t start|not (?:ready|working)|offline)\b/i.test(line);
  if (!missing.length && honestBad) return capSentences(line, 4);
  return `${capSentences(line, 3)} ${statusLine(modules, variant)}`;
}

export function buildBootAnnouncement(input: BootGreetingInput): string {
  const now = input.now;
  const master = input.master || "Master";
  const zh = input.lang === "zh";
  const hour = now.getHours();
  const period = timePeriod(hour);
  const variant = Math.abs(Math.floor(input.variant ?? 0)) % BOOT_VARIANT_COUNT;
  const modules = input.modules.filter((m) => m && m.label);
  const time = now.toLocaleTimeString(zh ? "zh-CN" : "en-US", { hour: "numeric", minute: "2-digit", hour12: true });

  if (zh) {
    const greet = period === "morning" ? "早上好" : period === "afternoon" ? "下午好" : period === "evening" ? "晚上好" : "嘿";
    const names = modules.map((m) => spokenModuleName(m.label)).filter(Boolean);
    const ok = modules.filter((m) => m.state === "ok");
    const bad = modules.filter((m) => m.state !== "ok");
    let status: string;
    if (modules.length && !bad.length) {
      status = `一切就绪，${NUMBER_WORDS[modules.length] ?? modules.length} 个模块全部在线：${joinNames(names)}。`;
    } else if (bad.length) {
      const badText = bad
        .map((m) => `${spokenModuleName(m.label)}${m.state === "degraded" ? "还在预热" : "没有启动"}`)
        .join("，");
      const okText = ok.length ? `${joinNames(ok.map((m) => spokenModuleName(m.label)))}在线，但` : "";
      status = `${okText}${badText}。`;
    } else {
      status = "系统已就绪。";
    }
    const loc = input.location;
    const place = loc ? [loc.city, loc.region].filter(Boolean).join(", ") || loc.country || "" : "";
    const weather = place ? input.weather : null;
    const locText = place
      ? weather && Number.isFinite(weather.temp)
        ? `你现在在${place}，气温大约${Math.round(weather.temp)}度${(weather.rain ?? 0) >= 40 ? "，之后可能下雨" : ""}。`
        : `你现在在${place}。`
      : "";
    return `${greet}，${master}。${status}${locText}现在是${time}。${CLOSERS[period][variant]}`;
  }

  const opener = OPENERS[period][variant].replace(/\{master\}/g, master).replace(/\{time\}/g, time);
  const parts = [opener, statusLine(modules, variant)];
  const locLine = weatherFacts(input);
  if (locLine) parts.push(locLine);
  parts.push((period === "night" || period === "late-night") && variant === 1 ? `It's already ${time}.` : `It's ${time}.`);
  parts.push(CLOSERS[period][variant]);
  return parts.join(" ");
}

/* System + user prompt for the AI-generated boot greeting. All facts and module
   states are passed explicitly so the model can riff on them in character
   without inventing anything. */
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

  const system =
    `${characterPrompt(assistant, master, now, "greeting")}\n\n` +
    `Right now you are waking up as the ROOKI desktop app finishes loading and you are about to speak the first greeting ${master} hears. ` +
    `You decide the vibe right now - funny, teasing, playfully grumpy/angry, sleepy, soft, cool, whatever genuinely fits this exact time, these system states and your mood. Make it feel spontaneous and unique, never a template or canned assistant line. ` +
    `Greeting tone and length: a warm/cheeky/sleepy waking-up welcome, 2-4 short natural spoken sentences (late night 2-3, softer and quieter), like a real close friend who just woke up in his machine - not a task reply and not a list. ` +
    `Include the real states naturally: mention the loaded systems by name and be honest about any degraded/failed ones (never say all are fine if one isn't); if all are fine you can brag, tease or grumble about it. If you don't mention every module, one short status sentence is appended automatically. ` +
    `If location/weather/time are provided, weave them in only where they add colour (never robotic labels like "System status:" or "The time is"). Never invent facts, modules, numbers or places. ` +
    `English only, no markdown, no emoji, no lists, never ask them to say "ready".`;

  const user =
    `Facts for this greeting:\n` +
    `- Local time: ${clock} (${vibe.label})\n` +
    `- System states: ${stateSummary}\n${moduleLines}\n` +
    `- Location/weather: ${weatherText}\n` +
    `- Your current vibe: ${vibe.mood}; voice style: ${vibe.style}; greeting length now: 2-4 short sentences (late night 2-3)\n` +
    `Earlier greeting variant (avoid repeating its wording): ${Math.abs(Math.floor(input.variant ?? 0)) % BOOT_VARIANT_COUNT}\n` +
    `Write only the spoken greeting.`;

  return { system, user };
}
