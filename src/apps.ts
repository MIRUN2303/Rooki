/* Fast bind for desktop app control phrases ("open notepad", "close chrome",
   "what apps are open"). Ambiguous requests still go through the model. */

export interface AppCommand {
  tool: "app.open" | "app.close" | "app.focus" | "app.list";
  args: Record<string, unknown>;
}

export interface BrowserCommand {
  url: string;
  browser?: string;
}

const WEB_SITES: Record<string, string> = {
  google: "https://www.google.com",
  "google map": "https://www.google.com/maps",
  "google maps": "https://www.google.com/maps",
  maps: "https://www.google.com/maps",
  youtube: "https://www.youtube.com",
  "youtube music": "https://music.youtube.com",
  gmail: "https://mail.google.com",
  "google drive": "https://drive.google.com",
  "google docs": "https://docs.google.com",
  "google sheets": "https://docs.google.com/spreadsheets",
  "google translate": "https://translate.google.com",
  "google calendar": "https://calendar.google.com",
  "google photos": "https://photos.google.com",
  "google keep": "https://keep.google.com",
  whatsapp: "https://web.whatsapp.com",
  instagram: "https://www.instagram.com",
  facebook: "https://www.facebook.com",
  twitter: "https://x.com",
  x: "https://x.com",
  spotify: "https://open.spotify.com",
  netflix: "https://www.netflix.com",
  amazon: "https://www.amazon.in",
  flipkart: "https://www.flipkart.com",
  reddit: "https://www.reddit.com",
  linkedin: "https://www.linkedin.com",
  github: "https://github.com",
  stackoverflow: "https://stackoverflow.com",
  wikipedia: "https://www.wikipedia.org",
  chatgpt: "https://chatgpt.com",
  gemini: "https://gemini.google.com",
};

const BROWSER_ALIASES: Record<string, string> = {
  chrome: "chrome",
  "google chrome": "chrome",
  brave: "brave",
  edge: "edge",
  "microsoft edge": "edge",
  firefox: "firefox",
  opera: "opera",
  vivaldi: "vivaldi",
  chromium: "chromium",
};

const MUSIC_HOSTS = [
  "music.youtube.com",
  "open.spotify.com",
  "play.spotify.com",
  "spotify.com",
  "soundcloud.com",
  "m.soundcloud.com",
  "music.apple.com",
  "gaana.com",
  "jiosaavn.com",
  "wynk.in",
  "deezer.com",
  "tidal.com",
  "listen.tidal.com",
  "pandora.com",
  "audiomack.com",
  "hungama.com",
];

/* Default browser policy: music playback -> Brave, everything else -> Chrome. */
export function defaultBrowserFor(url: string, purpose?: string): "chrome" | "brave" {
  if (purpose === "music") return "brave";
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (MUSIC_HOSTS.includes(host)) return "brave";
  } catch {
    /* not a valid URL -> generic browsing */
  }
  return "chrome";
}

/* Fast bind for "open google maps in chrome" / "open youtube" / "open
   site.com in brave". Installed desktop apps ("open notepad") return null. */
export function parseBrowserPhrase(raw: string): BrowserCommand | null {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^(?:please|hey rooki|rooki|can you|could you|would you)\s+/, "")
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return null;
  const prepped = s.replace(/^(?:show|give)\s+me\s+/, "open ");

  let target = "";
  let browser: string | undefined;
  const inBrowser =
    /^(?:open|launch|start|go\s+to)\s+(?:the\s+)?(.+?)\s+(?:in|on|using|with)\s+(?:the\s+)?(google\s+chrome|microsoft\s+edge|chrome|brave|edge|firefox|opera|vivaldi|chromium|web\s+browser|browser)(?:\s+browser)?$/.exec(prepped);
  if (inBrowser) {
    target = inBrowser[1].trim();
    browser = BROWSER_ALIASES[inBrowser[2]];
  } else {
    const m = /^(?:open|launch|start|go\s+to)\s+(?:the\s+)?(.+)$/.exec(prepped);
    if (!m) return null;
    target = m[1].trim().replace(/\s+(?:website|site|web\s*page|page)$/, "").trim();
  }
  if (!target) return null;
  const pick = (url: string): BrowserCommand => {
    const chosen = browser ?? (defaultBrowserFor(url) === "brave" ? "brave" : undefined);
    return { url, ...(chosen ? { browser: chosen } : {}) };
  };
  if (/^https?:\/\//.test(target)) return pick(target);
  if (/^[\w-]+\.(?:com|org|net|io|ai|dev|co|in|uk|app|gg|tv|me|gov|edu)(?:\/\S*)?$/.test(target)) {
    return pick(`https://${target}`);
  }
  const key = target.replace(/^the\s+/, "").replace(/\s+/g, " ").trim();
  const direct = WEB_SITES[key];
  if (direct) return pick(direct);
  if (browser) {
    return { url: `https://www.google.com/search?q=${encodeURIComponent(target)}`, browser };
  }
  return null;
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
