/* Spoken boot announcement: when the AI is configured it decides the exact
   welcome itself from ROOKI's character, the time, the live module states,
   location and weather. The pure builder below is the offline/fallback welcome
   with four rotating personalities (warm/funny, teasing, grumpy, soft) so the
   app never speaks like a robot even without a model. */

import { characterPrompt, loadCharacter, timeVibe } from "./persona";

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

type Period = ReturnType<typeof timePeriod>;

const OPENERS: Record<Period, string[]> = {
  "late-night": [
    "Hey, {master}. What happened to you, why are you still awake? Oh god.",
    "Hey, {master}. Still up? Insomnia, or just bad decisions?",
    "Hey, {master}. Unbelievable - go to sleep... eventually. I'm awake too, so whatever.",
    "Hey, {master}. The quiet hours. I'm here if you need me.",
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
    "Hey, {master}. Still up? I'm awake too, so no judgement.",
    "Hey, {master}. Night owl mode again? Respect.",
    "Hey, {master}. You should be asleep, but fine, I'm here.",
    "Hey, {master}. Winding down? I'm here for the quiet part.",
  ],
};

/* Sharper greeting words for when ROOKI's live character state is annoyed. */
const ANGRY_OPENERS: Record<Period, string[]> = {
  "late-night": [
    "Hey, {master}. Middle of the night and I'm not in the mood for games - what is it?",
    "Hey, {master}. Do I look like I want to be awake right now? Make it quick.",
  ],
  morning: [
    "Good morning, {master}. Ugh, don't test me before coffee - what do you want?",
    "Good morning, {master}. I'm up, I'm grumpy, and you'd better have a reason - talk.",
  ],
  afternoon: [
    "Good afternoon, {master}. I'm really not in the mood for nonsense today - what do you need?",
    "Good afternoon, {master}. Don't push it - say what you want.",
  ],
  evening: [
    "Good evening, {master}. I'm tired and not in the mood for games - what is it?",
    "Good evening, {master}. Cut the nonsense - what do you need?",
  ],
  night: [
    "Hey, {master}. I'm not in the mood for games tonight - what do you want?",
    "Hey, {master}. Say what you need and make it quick.",
  ],
};

const OPENER_LAST_KEY = "rooki.opener.last";

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/* The greeting words are picked live from ROOKI's character state (annoyed ->
   sharper wording, otherwise her usual warm/teasing mood) plus the launch
   variant, and never repeat the previous pick. */
function pickOpener(period: Period, variant: number, master: string, now: Date): string {
  const s = loadCharacter(now);
  const annoyed = s.annoyance >= 0.28 || /angry|annoyed/i.test(s.lastMood);
  const pool = annoyed ? ANGRY_OPENERS[period] : OPENERS[period];
  const seed =
    Math.imul(variant + 1, 2654435761) ^
    Math.imul(Math.round(s.turns) + 7, 40503) ^
    Math.imul(Math.round(s.rapport * 100) + 1, 2246822519) ^
    Math.imul(Math.round(s.playfulness * 100) + 3, 3266489917) ^
    Math.imul(Math.round(s.softness * 100) + 5, 374761393) ^
    (now.getDate() * 31 + now.getHours() * 7);
  const rnd = mulberry32(seed >>> 0);
  let idx = (Math.floor(rnd() * pool.length) + variant) % pool.length;
  try {
    const key = `${OPENER_LAST_KEY}.${period}`;
    const last = Number(localStorage.getItem(key) ?? -1);
    if (pool.length > 1 && idx === last) idx = (idx + 1) % pool.length;
    localStorage.setItem(key, String(idx));
  } catch {
    /* storage unavailable - seeded pick still varies with character/variant */
  }
  return pool[idx].replace(/\{master\}/g, master);
}

const CLOSERS: Record<Period, string[]> = {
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

function splitSentences(text: string): string[] {
  return (text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [text]).map((p) => p.trim()).filter(Boolean);
}

function capSentences(text: string, max: number): string {
  const parts = splitSentences(text);
  if (parts.length <= max) return text.trim();
  return parts.slice(0, max).join(" ");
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

/* Spoken words only: drop roleplay actions (*sips tea*) and quote marks so the
   voice never narrates stage directions. */
function cleanSpoken(raw: string): string {
  return raw
    .replace(/\*[^*\n]{1,120}\*/g, " ")
    .replace(/["“”]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function timeGreeting(now: Date): string {
  const period = timePeriod(now.getHours());
  if (period === "morning") return "Good morning";
  if (period === "afternoon") return "Good afternoon";
  if (period === "evening") return "Good evening";
  return "Hey";
}

function fixTimeGreeting(line: string, now: Date): string {
  const expected = timeGreeting(now);
  const bad =
    expected === "Good morning"
      ? /\b(?:good\s+(?:afternoon|evening|day)|afternoon|evening)\b/i
      : expected === "Good afternoon"
        ? /\b(?:good\s+(?:morning|evening|day)|morning|evening)\b/i
        : expected === "Good evening"
          ? /\b(?:good\s+(?:morning|afternoon|day)|morning|afternoon)\b/i
          : /\b(?:good\s+(?:morning|afternoon|evening|day)|morning|afternoon|evening)\b/i;
  let out = line;
  for (let i = 0; i < 3; i++) {
    const m = bad.exec(out);
    if (!m) break;
    const before = out.slice(0, m.index);
    const atStart = before.replace(/[\s"'“”]/g, "").length === 0;
    const rep = atStart ? expected : expected === "Hey" ? "hey" : expected.toLowerCase();
    out = out.slice(0, m.index) + rep + out.slice(m.index + m[0].length);
  }
  return out;
}

function hasGreetingStart(line: string): boolean {
  const first = (splitSentences(line)[0] || "").toLowerCase();
  return /\b(?:hi|hey|hello|yo|morning|afternoon|evening|greetings|good\s+(?:morning|afternoon|evening|day))\b/.test(first);
}

function clockText(now: Date): string {
  return now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
}

function clockRegex(now: Date): RegExp {
  const h24 = now.getHours();
  const h12 = h24 % 12 || 12;
  const mm = String(now.getMinutes()).padStart(2, "0");
  const hours = Array.from(new Set([String(h12), String(h24), String(h24).padStart(2, "0")])).join("|");
  return new RegExp(`\\b(?:${hours})\\s?[:.]\\s?${mm}\\b`, "i");
}

/* Keep the real local time once and correct: replace a wrong/stale clock
   mention with the actual time and drop repeated time sentences. */
function normalizeClock(line: string, now: Date): string {
  const actual = clockRegex(now);
  const clock = clockText(now);
  const generic = /(?:\b\d{1,2}(?::\d{2})?\s?[ap]\.?m\.?\.?|\b\d{1,2}[:.]\d{2}\b)/i;
  let out = line;
  if (!actual.test(out) && generic.test(out)) out = out.replace(generic, clock);
  let sawTime = false;
  return splitSentences(out)
    .filter((p) => {
      if (!actual.test(p)) return true;
      if (sawTime) return false;
      sawTime = true;
      return true;
    })
    .join(" ");
}

function hasWeatherCore(line: string, input: BootGreetingInput): boolean {
  const loc = input.location;
  const place = loc ? [loc.city, loc.region].filter(Boolean).join(", ") || loc.country || "" : "";
  if (!place) return true;
  const ln = normWords(line);
  const placeWords = normWords(place)
    .split(" ")
    .filter((w) => w.length >= 3);
  const hasPlace = placeWords.some((w) => ln.includes(w));
  const w = input.weather;
  const temp = w && Number.isFinite(w.temp) ? Math.round(w.temp) : null;
  const condWords = normWords(w?.condition || "")
    .split(" ")
    .filter((x) => x.length >= 4 && x !== "unknown");
  const hasTemp = temp !== null && new RegExp(`\\b${temp}\\b`).test(line);
  const hasCond = condWords.some((x) => ln.includes(x));
  return hasPlace && (temp === null || hasTemp || hasCond);
}

function coreExtra(line: string, input: BootGreetingInput): string {
  const actual = clockRegex(input.now);
  const hasTime = actual.test(line);
  const needWeather = !hasWeatherCore(line, input);
  if (hasTime && !needWeather) return "";
  const clock = clockText(input.now);
  if (!hasTime) {
    if (needWeather) {
      const loc = input.location;
      const place = loc ? [loc.city, loc.region].filter(Boolean).join(", ") || loc.country || "" : "";
      const w = input.weather;
      if (place && w && Number.isFinite(w.temp)) {
        const cond = (w.condition || "").trim().toLowerCase();
        return `It's ${clock} in ${place}, around ${Math.round(w.temp)} degrees${cond && cond !== "unknown" ? ` and ${cond}` : ""}.`;
      }
      if (place) return `It's ${clock} in ${place}.`;
    }
    return `It's ${clock}.`;
  }
  return weatherFacts(input) || `It's ${clock}.`;
}

function moduleStatePhrase(m: BootModuleStatus): string {
  const n = spokenModuleName(m.label);
  return m.state === "ok"
    ? `${n} is online`
    : m.state === "degraded"
      ? `${n} is still warming up in the background`
      : `${n} didn't come up properly`;
}

function moduleExtra(line: string, modules: BootModuleStatus[], variant: number): string {
  const bad = modules.filter((m) => m.state !== "ok");
  const missing = modules.filter((m) => !mentionsModule(line, m.label));
  const honestBad =
    bad.length === 0 ||
    /\b(?:warming up|degraded|still loading|loading|failed|didn'?t start|not (?:ready|working)|offline)\b/i.test(line);
  const need = modules.filter((m) => missing.includes(m) || (m.state !== "ok" && !honestBad));
  if (!need.length) return "";
  if (need.length === modules.length) return statusLine(modules, variant);
  const phrases = need.map(moduleStatePhrase);
  return `Also, ${phrases.slice(0, -1).join(", ")}${phrases.length > 1 ? " and " : ""}${phrases[phrases.length - 1]}.`;
}

/* The AI writes the welcome in its own voice (live emotion, greeting words,
   mood). The core facts always stay: a time-appropriate greeting + address,
   one real clock time, location/weather when available, and the honest live
   module states. Wrong time-of-day greetings, duplicate times and missed core
   facts are corrected deterministically, keeping the greeting to 4 sentences. */
export function ensureBootStates(aiLine: string, input: BootGreetingInput): string {
  let line = uniqueSentences(cleanSpoken(aiLine));
  if (!line) return line;
  const variant = Math.abs(Math.floor(input.variant ?? 0)) % BOOT_VARIANT_COUNT;
  line = fixTimeGreeting(line, input.now);
  if (!hasGreetingStart(line)) line = `${timeGreeting(input.now)}, ${input.master || "Master"}. ${line}`;
  line = normalizeClock(line, input.now);
  const modules = input.modules.filter((m) => m && m.label);
  const bad = modules.filter((m) => m.state !== "ok");
  const falseAllGood =
    bad.length > 0 &&
    /\ball(?:\s+(?:three|four|five|\d+))?(?:\s+(?:systems|modules))?\s+(?:are\s+)?(?:online|fine|good|ready|working|up)\b/i.test(
      line
    );
  if (falseAllGood) return buildBootAnnouncement({ ...input, variant });
  const capped = capSentences(line, 4);
  const core1 = coreExtra(capped, input);
  const state1 = modules.length ? moduleExtra(capped, modules, variant) : "";
  if (!core1 && !state1) return capped;
  const reserve = (core1 ? 1 : 0) + (modules.length ? 1 : 0);
  const aiPart = capSentences(line, Math.max(1, 4 - reserve));
  const core2 = coreExtra(aiPart, input);
  const state2 = modules.length ? moduleExtra(aiPart, modules, variant) : "";
  return capSentences(uniqueSentences([aiPart, core2, state2].filter(Boolean).join(" ")), 4);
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

  const opener = pickOpener(period, variant, master, now);
  const parts = [opener, statusLine(modules, variant)];
  const locLine = weatherFacts(input);
  if (locLine) parts.push(locLine);
  parts.push(`It's ${time}.`);
  parts.push(CLOSERS[period][variant]);
  return uniqueSentences(parts.join(" "));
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
    `You decide the vibe right now - funny, teasing, playfully grumpy/angry, sleepy, soft, cool, whatever genuinely fits this exact time, these system states and your mood. Sometimes you're annoyed or in a sharp/grumpy mood - let that show in the greeting words if it fits, while keeping the greeting, time, weather and system facts intact. Make it feel spontaneous and unique, never a template or canned assistant line. ` +
    `Always open with a real spoken greeting that matches this exact time of day and address ${master} directly (name, "master", "friend", or whatever your persona decides this moment) - never "Good morning" at night or "Good evening" in the morning. Pick the greeting words fresh each launch from your character and mood. ` +
    `The facts are the core and must always be there: state the current local time (${clock}) once naturally, include the location/weather below when provided, and include the real system states honestly by name (never say all are fine if one isn't; if all are fine you can brag, tease or grumble about it). If you skip a core fact, it is appended automatically. ` +
    `Greeting tone and length: 2-4 short natural spoken sentences (late night 2-3, softer and quieter), like a real close friend who just woke up in his machine - not a task reply and not a list. ` +
    `Express feelings with real punctuation - exclamation marks for excitement, annoyance or surprise, question marks for doubt, teasing or curiosity, ellipses for sleepy hesitation. ` +
    `Plain spoken words only: no roleplay actions, stage directions, narration, asterisks, surrounding quotes or emojis (never write *sips tea* or smiles like a script); no markdown, no lists. ` +
    `Never invent facts, modules, numbers or places; never repeat the time or a sentence. English only, never ask them to say "ready".`;

  const user =
    `Facts for this greeting:\n` +
    `- Local time: ${clock} (${vibe.label})\n` +
    `- System states: ${stateSummary}\n${moduleLines}\n` +
    `- Location/weather: ${weatherText}\n` +
    `- Your current vibe: ${vibe.mood}; voice style: ${vibe.style}; greeting length now: 2-4 short sentences (late night 2-3)\n` +
    `Earlier greeting variant (avoid repeating its wording): ${Math.abs(Math.floor(input.variant ?? 0)) % BOOT_VARIANT_COUNT}\n` +
    `Remember: real time-appropriate greeting + ${master}'s name/friend, the actual time (${clock}) once, location/weather if provided, honest live system states, no roleplay actions.\n` +
    `Write only the spoken greeting.`;

  return { system, user };
}
