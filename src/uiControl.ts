/* Voice/tool commands for the app interface (tabs, panels) and image search.
   Pure parsing kept separate so App, tools and selfcheck share one truth. */

export type UiAction = "show" | "close" | "toggle";
export type UiPanel = "research" | "images" | "calendar" | "map" | "settings" | "chart" | "media";
export type UiTarget = UiPanel | "all";
export type SchedulerView = "month" | "day" | "reminders" | "schedules";

export interface UiCommand {
  action: UiAction;
  target: UiTarget;
  /** sub-view inside the calendar panel (month/day/reminders/schedules) */
  view?: SchedulerView;
}

export interface UiState {
  researchOpen: boolean;
  stackTab: "research" | "images" | "sched" | "map";
  schedOpen: boolean;
  mapOpen: boolean;
  dataOpen: boolean;
  mediaOpen: boolean;
  settingsOpen: boolean;
  hasChart: boolean;
  hasMedia: boolean;
}

export interface UiResult {
  ok: boolean;
  message: string;
  error?: string;
  state?: UiState;
}

const ALIASES: Record<string, UiTarget> = {
  research: "research",
  results: "research",
  sources: "research",
  "research results": "research",
  "research findings": "research",
  "research summary": "research",
  image: "images",
  images: "images",
  picture: "images",
  pictures: "images",
  photo: "images",
  photos: "images",
  gallery: "images",
  "image results": "images",
  calendar: "calendar",
  schedule: "calendar",
  scheduler: "calendar",
  reminder: "calendar",
  reminders: "calendar",
  agenda: "calendar",
  tasks: "calendar",
  "reminder list": "calendar",
  "reminders list": "calendar",
  "my reminders": "calendar",
  "my schedules": "calendar",
  "schedules list": "calendar",
  "schedule list": "calendar",
  "scheduler list": "calendar",
  "scheduled tasks": "calendar",
  "monthly calendar": "calendar",
  "month calendar": "calendar",
  "calendar month": "calendar",
  "month view": "calendar",
  "monthly view": "calendar",
  "monthly schedule": "calendar",
  "monthly planner": "calendar",
  "day calendar": "calendar",
  "daily calendar": "calendar",
  "day view": "calendar",
  "daily view": "calendar",
  "daily schedule": "calendar",
  "daily planner": "calendar",
  "list view": "calendar",
  "agenda list": "calendar",
  map: "map",
  maps: "map",
  settings: "settings",
  setting: "settings",
  preferences: "settings",
  config: "settings",
  configuration: "settings",
  chart: "chart",
  charts: "chart",
  graph: "chart",
  plot: "chart",
  data: "chart",
  media: "media",
  "media player": "media",
  player: "media",
  "music player": "media",
  "video player": "media",
  "now playing": "media",
  music: "media",
  video: "media",
  all: "all",
  everything: "all",
  panels: "all",
  windows: "all",
  "all panels": "all",
  "everything open": "all",
};

function normTarget(raw: string): string {
  let s = String(raw ?? "")
    .toLowerCase()
    .replace(/[_\-]+/g, " ")
    .replace(/[.!?,;:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  for (let i = 0; i < 5; i++) {
    const next = s
      .replace(/^(?:please|can you|could you|hey rooki|rooki|the|my|a|an|me|to|back|over|switch to|go to|open|show|close|hide|toggle)\s+/, "")
      .trim();
    if (next === s) break;
    s = next;
  }
  for (let i = 0; i < 5; i++) {
    /* "day view" / "month view" / "list view" are sub-tab names, not suffixes */
    if (/^(?:month(?:ly)?|day|daily|list|agenda)\s+view$/.test(s)) break;
    const next = s.replace(/\s+(?:tab|tabs|panel|panels|window|view|screen|section|page|please)$/, "").trim();
    if (next === s) break;
    s = next;
  }
  return s.replace(/^(?:tab|tabs)\s+/, "").replace(/\s+/g, " ").trim();
}

function schedulerViewOf(s: string): SchedulerView | undefined {
  if (/\bmonth(?:ly)?\b|\bcalendar month\b/.test(s)) return "month";
  if (/\bday(?:ly)?\b/.test(s)) return "day";
  if (/\breminders?\b/.test(s)) return "reminders";
  if (/\bschedules?\b|\bscheduled\b|\bscheduler\b/.test(s)) return "schedules";
  return undefined;
}

export function parseUiTargetExact(raw: string): UiTarget | null {
  const s = normTarget(raw);
  if (!s) return null;
  return ALIASES[s] ?? null;
}

function viewForTarget(raw: string, target: UiTarget): SchedulerView | undefined {
  if (target !== "calendar") return undefined;
  return schedulerViewOf(String(raw ?? "").toLowerCase());
}

export function parseUiCommand(args: Record<string, unknown>): UiCommand | null {
  if (!args || typeof args !== "object") return null;
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = args[k];
      if (v !== undefined && v !== null && String(v).trim() !== "") return String(v);
    }
    return "";
  };
  const actionRaw = pick("action", "command", "operation", "op", "verb", "task", "mode");
  const targetRaw = pick("target", "panel", "tab", "view", "window", "section", "name", "where", "item", "destination", "screen");
  const viewRaw = pick("view", "subview", "group", "list", "listGroup", "section");
  const a = actionRaw.toLowerCase().replace(/[_\-]+/g, " ").trim();
  let action: UiAction | null = null;
  if (/\b(?:close|hide|dismiss|minimi[sz]e|shut|exit|remove|collapse|clear)\b/.test(a)) action = "close";
  else if (/\btoggle\b/.test(a)) action = "toggle";
  else if (/\b(?:show|open|switch|go|select|focus|display|bring|reveal|view|activate)\b/.test(a)) action = "show";

  let target = targetRaw ? parseUiTargetExact(targetRaw) : null;
  const viewSource = [targetRaw, viewRaw, a].filter(Boolean).join(" ");
  if (!target && a) target = parseUiTargetExact(a);
  if (!target && targetRaw) {
    /* compound target like "monthly calendar tab" or "reminders list" */
    const n = normTarget(targetRaw);
    const hit = Object.keys(ALIASES).find((k) => n === k || (k.includes(" ") && n.endsWith(k)));
    if (hit) target = ALIASES[hit];
  }
  if (!action && target) action = "show";
  if (action === "close" && !target) target = "all";
  if (!action || !target) return null;
  if ((action === "show" || action === "toggle") && target === "all") return null;
  const view = viewRaw ? schedulerViewOf(viewRaw.toLowerCase()) ?? viewForTarget(viewSource, target) : viewForTarget(viewSource, target);
  return { action, target, ...(view ? { view } : {}) };
}

/* fast bind: one short command, no extra words ("show research on X" must not match) */
export function parseUiPhrase(raw: string): UiCommand | null {
  let s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_\-]+/g, " ")
    .replace(/[.!?,;:]+$/g, "")
    .replace(/\s+/g, " ");
  s = s.replace(/^(?:please|hey rooki|rooki|can you|could you|would you)\s+/, "").trim();
  const m = /^(open|show|switch|go|display|bring|close|hide|dismiss|toggle)\b\s*(.*)$/.exec(s);
  if (!m) return null;
  const verb = m[1];
  let rest = m[2].trim();
  if (verb === "bring") {
    if (!/^up\b/.test(rest)) return null;
    rest = rest.replace(/^up\s*/, "");
  }
  if (verb === "go") {
    if (!/^to\b/.test(rest)) return null;
    rest = rest.replace(/^to\s*/, "");
  }
  if (verb === "switch") rest = rest.replace(/^(?:tabs?\s+)?to\s+/, "").replace(/^tabs?\s+/, "").trim();
  if (!rest) return null;
  const action: UiAction = /^(close|hide|dismiss)$/.test(verb) ? "close" : verb === "toggle" ? "toggle" : "show";
  let target = parseUiTargetExact(rest);
  if (!target) {
    /* phrase like "open the month view in the calendar" or "show my reminders list" */
    const n = normTarget(rest);
    const hit = Object.keys(ALIASES)
      .filter((k) => k.includes(" "))
      .sort((a, b) => b.length - a.length)
      .find((k) => n === k || n.includes(k));
    if (hit) target = ALIASES[hit];
  }
  if (!target && action === "close" && /^(?:it|this|that|this panel|the panel|the tab|the screen|everything|all)$/.test(rest)) {
    target = "all";
  }
  if (!target) return null;
  if (action !== "close" && target === "all") return null;
  const view = viewForTarget(rest, target);
  return { action, target, ...(view ? { view } : {}) };
}

/* fast bind: "show images of X" / "show relevant images for this result".
   Empty query means use the last research result. */
export function parseImagePhrase(raw: string): { query: string; fromWebsite?: boolean } | null {
  const s = String(raw ?? "").trim().replace(/[.!?]+$/g, "").trim();
  const VERB = "(?:please\\s+)?(?:show|find|get|give|display|fetch|search(?:\\s+for)?|pull\\s+up|bring|use)\\s+(?:me\\s+)?";
  /* "bring it from their website" / "show the images from their official site" */
  const fromThem = new RegExp(
    `^${VERB}(?:(?:it|them|those|these|the\\s+(?:images?|pictures?|photos?|pics?)|some\\s+(?:images?|pictures?|photos?|pics?))\\s+)?(?:from|on)\\s+(?:their|its|that\\s+brand'?s?|the\\s+brand'?s?)\\s+(?:own\\s+)?(?:official\\s+)?(?:web\\s?site|site|webpage|homepage)$`,
    "i"
  ).exec(s);
  if (fromThem) return { query: "", fromWebsite: true };
  /* "bring images from Acme's official website" / "show photos from acme.com" */
  const fromBrand = new RegExp(
    `^${VERB}(?:some\\s+|the\\s+)?(?:images?|pictures?|photos?|pics?)\\s+(?:of|for|from)\\s+(.+?)(?:'s|’s)?\\s+(?:own\\s+)?(?:official\\s+)?(?:web\\s?site|site|webpage|homepage)$`,
    "i"
  ).exec(s);
  if (fromBrand) {
    const q = fromBrand[1].replace(/^(?:the|this|that|my|our)\s+/i, "").trim();
    return { query: q, fromWebsite: true };
  }
  /* "bring images from acme.com" */
  const fromDomain = new RegExp(
    `^${VERB}(?:some\\s+|the\\s+)?(?:images?|pictures?|photos?|pics?)\\s+from\\s+((?:https?:\\/\\/)?(?:[\\w-]+\\.)+[a-z]{2,}(?:\\/\\S*)?)$`,
    "i"
  ).exec(s);
  if (fromDomain) return { query: fromDomain[1].trim(), fromWebsite: true };
  const m =
    /^(?:please\s+)?(?:show|find|get|give|display|fetch|search(?:\s+for)?|pull\s+up|bring)\s+(?:me\s+)?(?:some\s+|the\s+)?(?:most\s+)?(?:relevant\s+|latest\s+|related\s+)?(?:images?|pictures?|photos?|pics?)\b(?:\s+(?:of|for|about|on|related\s+to|from|to))?\s*(.*)$/i.exec(
      s
    );
  if (!m) return null;
  let q = m[1]
    .trim()
    .replace(/^(?:the|this|that|my|our)\s+/i, "")
    .replace(/(?:'s|’s)?\s+(?:official\s+)?(?:web\s?site|site|webpage|homepage)$/i, "")
    .replace(/[.!?]+$/g, "")
    .trim();
  if (
    !q ||
    /^(?:result|results|research|research result|research results|it|them|this|that|topic)$/i.test(q) ||
    /^(?:current|latest|this|the)\s+(?:research|result|results|topic)$/i.test(q)
  ) {
    q = "";
  }
  const fromWebsite = /\b(?:website|web site|official site|their site)\b/i.test(s);
  return { query: q, ...(fromWebsite ? { fromWebsite: true } : {}) };
}
