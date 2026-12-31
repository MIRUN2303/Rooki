/* Fast bind for desktop app control phrases ("open notepad", "close chrome",
   "what apps are open"). Ambiguous requests still go through the model. */

export interface AppCommand {
  tool: "app.open" | "app.close" | "app.focus" | "app.list";
  args: Record<string, unknown>;
}

const PANELS = new Set([
  "research", "images", "image", "calendar", "scheduler", "schedule", "map", "settings",
  "chart", "charts", "media", "player", "tab", "tabs", "panel", "panels", "window",
  "research tab", "images tab", "the research tab", "the images tab", "the calendar",
  "the map", "settings window", "the settings", "music", "video", "youtube", "website",
  "url", "link", "browser",
]);

const cleanTarget = (raw: string): string =>
  raw
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^(?:the|my)\s+/i, "")
    .replace(/^app\s+/i, "")
    .replace(/\s+(?:app|application|program|window)$/i, "")
    .trim();

/* ROOKI's own surfaces (calendar sub-views, reminders/schedules lists, tabs,
   panels) must never be mistaken for a desktop application. */
const ROOKI_SURFACE =
  /^(?:.*\s)?(?:calendar|schedule|scheduler|reminders?(?:\s+list)?|schedules?(?:\s+list)?|scheduled\s+tasks|agenda|research|images?|gallery|map|settings|preferences|charts?|graphs?|media(?:\s+player)?|tabs?|panels?|month\s+view|day\s+view|list\s+view|monthly\s+\w+)$/i;

const isPanelTarget = (name: string): boolean => PANELS.has(name) || ROOKI_SURFACE.test(name);

/* compound tasks ("open chrome and go to X", "open site.com") belong to the
   AI computer-use loop, not a single app.open fast bind */
const COMPOUND_TASK =
  /\b(?:and|then|go\s+to|navigate|visit|search|type|press|click|scroll|play)\b|https?:\/\/|www\.|\b[\w-]+\.(?:com|org|net|io|ai|dev|co|in|uk|app|gg|tv|me)\b/i;

export function parseAppPhrase(raw: string): AppCommand | null {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^(?:please|hey rooki|rooki|can you|could you|would you)\s+/, "")
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || s.length > 80) return null;

  if (
    /^(?:what|which)\s+(?:apps?|applications?|programs?|windows?)\s+(?:are\s+)?(?:open|running)(?:\s+now)?$/.test(s) ||
    /^(?:list|show)\s+(?:all\s+)?(?:the\s+)?(?:open|running)\s+(?:apps?|applications?|programs?|windows?)$/.test(s) ||
    /^(?:open|running)\s+(?:apps?|applications?|programs?|windows?)$/.test(s)
  ) {
    return { tool: "app.list", args: {} };
  }

  let m =
    /^(?:open|launch|start|run)\s+(?:the\s+)?(.+?)(?:\s+(?:app|application|program))?$/.exec(s) ??
    /^(?:open|launch|start|run)\s+(.+)$/.exec(s);
  if (m) {
    const name = cleanTarget(m[1]);
    if (!name || isPanelTarget(name) || COMPOUND_TASK.test(name)) return null;
    if (/^(?:it|this|that|file|folder|link|website|site|page|url)$/.test(name)) return null;
    if (/^(?:file|folder|directory|drive|disk)\b/i.test(name)) return null;
    return { tool: "app.open", args: { name } };
  }

  m = /^(?:close|quit|kill|exit|terminate)\s+(?:the\s+)?(.+?)(?:\s+(?:app|application|program|window))?$/.exec(s);
  if (m) {
    const name = cleanTarget(m[1]);
    if (!name || isPanelTarget(name)) return null;
    if (/^(?:it|this|that|everything|all|tabs?|panels?)$/.test(name)) return null;
    return { tool: "app.close", args: { name } };
  }

  m = /^(?:focus|switch\s+to|bring\s+up|activate|go\s+to)\s+(?:the\s+)?(.+?)(?:\s+(?:app|application|program|window))?$/.exec(s);
  if (m) {
    const name = cleanTarget(m[1]);
    if (!name || isPanelTarget(name) || COMPOUND_TASK.test(name)) return null;
    return { tool: "app.focus", args: { name } };
  }

  return null;
}
