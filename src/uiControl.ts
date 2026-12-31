/* Voice/tool commands for the app interface (tabs, panels) and image search.
   Pure parsing kept separate so App, tools and selfcheck share one truth. */

export type UiAction = "show" | "close" | "toggle" | "resize";
export type UiPanel = "research" | "images" | "calendar" | "map" | "settings" | "chart" | "media";
export type UiTarget = UiPanel | "all";
export type SchedulerView = "month" | "day" | "reminders" | "schedules";
export type UiSize = "compact" | "medium" | "wide" | "full";
/** panels whose container width can be resized by the AI; persisted per tab */
export type LayoutPanel = "research" | "images" | "calendar" | "map" | "chart" | "media";
export type LayoutSizes = Partial<Record<LayoutPanel, UiSize>>;
export const UI_SIZES: UiSize[] = ["compact", "medium", "wide", "full"];
export const LAYOUT_PANELS: LayoutPanel[] = ["research", "images", "calendar", "map", "chart", "media"];

export function normalizeUiSize(raw: unknown): UiSize | null {
  const s = String(raw ?? "").toLowerCase().trim();
  if (!s) return null;
  if (/^(?:small|compact|narrow|slim|mini|tiny|xs?|s)$/.test(s)) return "compact";
  if (/^(?:medium|normal|default|standard|mid|m|md)$/.test(s)) return "medium";
  if (/^(?:wide|large|big|expanded|lg|l|xl)$/.test(s)) return "wide";
  if (/^(?:full|fullscreen|full-screen|full screen|max|maximi[sz]ed?|maximi[sz]e|xxl)$/.test(s)) return "full";
  return null;
}

export function layoutPanelOf(raw: unknown): LayoutPanel | null {
  const t = parseUiTargetExact(String(raw ?? ""));
  if (t === "research" || t === "images" || t === "calendar" || t === "map" || t === "chart" || t === "media")
    return t;
  return null;
}

export function sizeForPanel(sizes: LayoutSizes, panel: LayoutPanel): UiSize {
  return sizes[panel] ?? "medium";
}

const LAYOUT_KEY = "rooki.layout.sizes";
export function loadLayoutSizes(): LayoutSizes {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: LayoutSizes = {};
    for (const p of LAYOUT_PANELS) {
      const sz = normalizeUiSize(parsed?.[p]);
      if (sz) out[p] = sz;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveLayoutSizes(sizes: LayoutSizes): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(sizes));
  } catch {
    /* storage unavailable: layout stays in memory */
  }
}

export interface UiCommand {
  action: UiAction;
  target: UiTarget;
  /** sub-view inside the calendar panel (month/day/reminders/schedules) */
  view?: SchedulerView;
  /** container size variant the AI picked for the target panel */
  size?: UiSize;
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
  sizes: LayoutSizes;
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
  sched: "calendar",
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
  location: "map",
  locations: "map",
  directions: "map",
  route: "map",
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
  song: "media",
  songs: "media",
  track: "media",
  tracks: "media",
  playlist: "media",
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
  const sizeRaw = pick("size", "width", "scale", "layoutSize", "layout_size");
  const a = actionRaw.toLowerCase().replace(/[_\-]+/g, " ").trim();
  let size = normalizeUiSize(sizeRaw) ?? undefined;
  let action: UiAction | null = null;
  if (/\b(?:close|hide|dismiss|minimi[sz]e|shut|exit|remove|collapse|clear)\b/.test(a)) action = "close";
  else if (/\btoggle\b/.test(a)) action = "toggle";
  else if (/\b(?:resize|widen|enlarge|shrink|expand|maximi[sz]e)\b/.test(a)) {
    action = "resize";
    if (!size) {
      if (/\bmaximi[sz]e\b/.test(a)) size = "full";
      else if (/\b(?:widen|enlarge|expand)\b/.test(a)) size = "wide";
      else if (/\bshrink\b/.test(a)) size = "compact";
      else size = "medium";
    }
  } else if (/\b(?:show|open|switch|go|select|focus|display|bring|reveal|view|activate)\b/.test(a)) action = "show";

  let target = targetRaw ? parseUiTargetExact(targetRaw) : null;
  const viewSource = [targetRaw, viewRaw, a].filter(Boolean).join(" ");
  if (!target && a) target = parseUiTargetExact(a);
  if (!target && targetRaw) {
    /* compound target like "monthly calendar tab" or "reminders list" */
    const n = normTarget(targetRaw);
    const hit = Object.keys(ALIASES).find((k) => n === k || (k.includes(" ") && n.endsWith(k)));
    if (hit) target = ALIASES[hit];
  }
  if (size && target && (target === "all" || target === "settings")) size = undefined;
  if (!action && target) action = size ? "resize" : "show";
  if (action === "close" && !target) target = "all";
  if (!action || !target) return null;
  if ((action === "show" || action === "toggle") && target === "all") return null;
  if (action === "resize" && !size) return null;
  const view = viewRaw ? schedulerViewOf(viewRaw.toLowerCase()) ?? viewForTarget(viewSource, target) : viewForTarget(viewSource, target);
  return { action, target, ...(view ? { view } : {}), ...(size ? { size } : {}) };
}

/* fast bind: one short command, no extra words ("show research on X" must not match) */
const SIZE_WORD = "(compact|small|narrow|slim|medium|normal|default|wide|large|big|full|fullscreen|full screen|max|maximi[sz]ed|maximi[sz]e)";

/* pull a trailing size phrase like "wide", "in compact size" or "to full" off a command */
function takeSizeSuffix(text: string): { rest: string; size?: UiSize } {
  const m = new RegExp(`\\s+(?:to\\s+|as\\s+|in\\s+|into\\s+)?${SIZE_WORD}(?:\\s+size|\\s+view|\\s+width|\\s+layout)?$`, "i").exec(text);
  if (!m) return { rest: text };
  const size = normalizeUiSize(m[1]) ?? undefined;
  if (!size) return { rest: text };
  return { rest: text.slice(0, m.index).trim(), size };
}

/* fast bind: "make the calendar wide", "resize map to full", "set images to compact" */
export function parseSizePhrase(raw: string): UiCommand | null {
  let s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_\-]+/g, " ")
    .replace(/[.!?,;:]+$/g, "")
    .replace(/\s+/g, " ");
  s = s.replace(/^(?:please|hey rooki|rooki|can you|could you|would you)\s+/, "").trim();
  s = s.replace(/^(?:make|set|resize|change|put|keep|switch|turn|give)\s+/, "").trim();
  const { rest, size } = takeSizeSuffix(s);
  if (!size || !rest) return null;
  const target = parseUiTargetExact(rest);
  if (!target || target === "all" || target === "settings") return null;
  return { action: "resize", target, size };
}

export function parseUiPhrase(raw: string): UiCommand | null {
  let s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_\-]+/g, " ")
    .replace(/[.!?,;:]+$/g, "")
    .replace(/\s+/g, " ");
  s = s.replace(/^(?:please|hey rooki|rooki|can you|could you|would you)\s+/, "").trim();
  const m = /^(open|show|switch|go|display|bring|close|hide|dismiss|toggle)\b\s*(.*)$/.exec(s);
  if (!m) return parseSizePhrase(s);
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
  let size: UiSize | undefined;
  if (action !== "close") {
    const cut = takeSizeSuffix(rest);
    if (cut.size) {
      rest = cut.rest;
      size = cut.size;
    }
  }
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
  if (size && (target === "settings" || target === "all")) size = undefined;
  const view = viewForTarget(rest, target);
  return { action, target, ...(view ? { view } : {}), ...(size ? { size } : {}) };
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
