/* Typo correction for typed or transcribed input. Corrects unknown words
   against a small command/place vocabulary plus everything remembered in
   memory (favorite places, default location, names, facts), so a mistyped
   search still resolves to what the user meant. Conservative: known words
   and short tokens are never rewritten, and ambiguous matches are skipped. */

import { loadMemories, loadPermanent, loadSettings } from "./memory";

const COMMON_WORDS = [
  "weather", "temperature", "forecast", "humidity", "rain", "rainy", "cloudy", "sunny", "windy",
  "today", "tomorrow", "tonight", "yesterday", "morning", "afternoon", "evening", "night",
  "minute", "minutes", "hour", "hours", "second", "seconds", "week", "month", "year",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "remind", "reminder", "calendar", "schedule", "alarm", "timer", "time", "date", "event", "meeting", "appointment",
  "directions", "direction", "navigate", "navigation", "route", "distance", "nearest", "nearby",
  "location", "locate", "where", "address", "search", "find", "research", "remember", "forget",
  "play", "pause", "resume", "stop", "skip", "next", "previous", "volume", "louder", "quieter",
  "mute", "unmute", "music", "song", "video", "playlist", "queue", "youtube", "spotify",
  "open", "close", "start", "launch", "show", "screenshot", "brightness", "battery", "storage",
  "settings", "system", "bluetooth", "wifi", "network", "status", "message", "email", "translate",
  "calculate", "calculator", "news", "history", "what", "when", "please", "about", "there",
  "beach", "tower", "temple", "hotel", "airport", "station", "railway", "junction", "restaurant",
  "hospital", "college", "school", "university", "office", "street", "road", "park", "mall",
  "market", "bridge", "lake", "river", "mountain", "museum", "stadium", "theatre", "theater",
  "city", "town", "village", "nagar", "north", "south", "east", "west", "central", "main",
];

function wordsOf(text: string): string[] {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/* Vocabulary remembered from memory: saved/favorite places, default location,
   names and known facts. Never throws if storage is unavailable. */
export function memoryVocabulary(): string[] {
  const out = new Set<string>();
  try {
    const settings = loadSettings();
    for (const w of [...wordsOf(settings.assistantName), ...wordsOf(settings.masterName)]) out.add(w);
    for (const p of loadPermanent()) {
      for (const w of wordsOf(p.text)) if (w.length >= 4) out.add(w);
    }
    for (const m of loadMemories()) {
      if (m.meta?.active === "false") continue;
      const txt = String(m.text ?? "");
      const place = /(?:Favorite place:|Asked about place:|Preferred location is|The user is at|The user lives (?:in|at))\s*([^.(]+)/i.exec(txt);
      if (place) for (const w of wordsOf(place[1])) out.add(w);
      if (m.kind === "name" || m.meta?.category === "location") {
        for (const w of wordsOf(txt.replace(/^(?:Favorite place|Asked about place):?/i, ""))) out.add(w);
      }
    }
  } catch {
    /* storage unavailable */
  }
  return [...out];
}

export function correctSpelling(raw: string, extraVocab: string[] = []): string {
  const rawInput = String(raw ?? "");
  if (!rawInput.trim()) return rawInput;
  if (/[\u4e00-\u9fa5]/.test(rawInput)) return rawInput;
  /* STT splits/merges app names: "OpenCHAT GPT" / "chat gpt" -> ChatGPT */
  const input = rawInput
    .replace(/\bopen\s*chat\s*gpt\b/gi, "Open ChatGPT")
    .replace(/\bchat\s*gpt\b/gi, "ChatGPT");

  const vocab = new Set<string>(COMMON_WORDS);
  for (const w of memoryVocabulary()) vocab.add(w);
  for (const e of extraVocab) for (const w of wordsOf(e)) vocab.add(w);

  return input
    .split(/(\s+)/)
    .map((tok) => {
      if (!/^[A-Za-z][A-Za-z']*$/.test(tok)) return tok;
      const lower = tok.toLowerCase();
      if (lower.length < 4 || vocab.has(lower)) return tok;
      const maxD = lower.length >= 8 ? 2 : 1;
      let best = "";
      let bestD = maxD + 1;
      let ties = 0;
      for (const w of vocab) {
        if (Math.abs(w.length - lower.length) > maxD) continue;
        const d = editDistance(lower, w);
        if (d < bestD) {
          bestD = d;
          best = w;
          ties = 1;
        } else if (d === bestD && w !== best) {
          ties++;
        }
      }
      if (!best || ties > 1) return tok;
      return /^[A-Z]/.test(tok) ? best[0].toUpperCase() + best.slice(1) : best;
    })
    .join("");
}
