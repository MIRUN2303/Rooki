/* Voice/tool commands for the app interface (tabs, panels) and image search.
   Pure parsing kept separate so App, tools and selfcheck share one truth. */

export type UiAction = "show" | "close" | "toggle";
export type UiPanel = "research" | "images" | "calendar" | "map" | "settings" | "chart" | "media";
export type UiTarget = UiPanel | "all";

export interface UiCommand {
  action: UiAction;
  target: UiTarget;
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

export function parseUiTargetExact(raw: string): UiTarget | null {
  let s = String(raw ?? "")
    .toLowerCase()
    .replace(/[_\-]+/g, " ")
    .replace(/[.!?,;:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return null;
  for (let i = 0; i < 5; i++) {
    const next = s
      .replace(/^(?:please|can you|could you|hey rooki|rooki|the|my|a|an|me|to|back|over|switch to|go to|open|show|close|hide|toggle)\s+/, "")
      .trim();
    if (next === s) break;
    s = next;
  }
  for (let i = 0; i < 5; i++) {
    const next = s.replace(/\s+(?:tab|tabs|panel|panels|window|view|screen|section|page|please)$/, "").trim();
    if (next === s) break;
    s = next;
  }
  s = s.replace(/^(?:tab|tabs)\s+/, "").replace(/\s+/g, " ").trim();
  return ALIASES[s] ?? null;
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
  const a = actionRaw.toLowerCase().replace(/[_\-]+/g, " ").trim();
  let action: UiAction | null = null;
  if (/\b(?:close|hide|dismiss|minimi[sz]e|shut|exit|remove|collapse|clear)\b/.test(a)) action = "close";
  else if (/\btoggle\b/.test(a)) action = "toggle";
  else if (/\b(?:show|open|switch|go|select|focus|display|bring|reveal|view|activate)\b/.test(a)) action = "show";

  let target = targetRaw ? parseUiTargetExact(targetRaw) : null;
  if (!target && a) target = parseUiTargetExact(a);
  if (!action && target) action = "show";
  if (action === "close" && !target) target = "all";
  if (!action || !target) return null;
  if ((action === "show" || action === "toggle") && target === "all") return null;
  return { action, target };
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
  if (!target && action === "close" && /^(?:it|this|that|this panel|the panel|the tab|the screen|everything|all)$/.test(rest)) {
    target = "all";
  }
  if (!target) return null;
  if (action !== "close" && target === "all") return null;
  return { action, target };
}

/* fast bind: "show images of X" / "show relevant images for this result".
   Empty query means use the last research result. */
export function parseImagePhrase(raw: string): { query: string } | null {
  const s = String(raw ?? "").trim().replace(/[.!?]+$/g, "").trim();
  const m =
    /^(?:please\s+)?(?:show|find|get|give|display|fetch|search(?:\s+for)?|pull\s+up)\s+(?:me\s+)?(?:some\s+|the\s+)?(?:most\s+)?(?:relevant\s+|latest\s+|related\s+)?(?:images?|pictures?|photos?|pics?)\b(?:\s+(?:of|for|about|on|related\s+to|from|to))?\s*(.*)$/i.exec(
      s
    );
  if (!m) return null;
  let q = m[1]
    .trim()
    .replace(/^(?:the|this|that|my|our)\s+/i, "")
    .replace(/[.!?]+$/g, "")
    .trim();
  if (
    !q ||
    /^(?:result|results|research|research result|research results|it|them|this|that|topic)$/i.test(q) ||
    /^(?:current|latest|this|the)\s+(?:research|result|results|topic)$/i.test(q)
  ) {
    q = "";
  }
  return { query: q };
}
