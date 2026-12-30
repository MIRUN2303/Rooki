/* ponytail self-check — the smallest thing that fails if the new feedback /
   experience / interaction logic breaks. Bundled with vite, then run under node.
   Run: npm run selfcheck */

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => void store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};

(globalThis as unknown as { window: { dispatchEvent: () => boolean } }).window = {
  dispatchEvent: () => true,
};

const assert = (cond: unknown, msg: string): void => {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
};

const mm = await import("../src/memoryManager");
const ix = await import("../src/interaction");
const li = await import("../src/locationIntel");
const tl = await import("../src/tools");
const pl = await import("../src/pipeline");
const mem = await import("../src/memory");
const sc = await import("../src/scheduler");
const ui = await import("../src/uiControl");
const rs = await import("../src/research");
const cur = await import("../src/cursor");
const apps = await import("../src/apps");
const fileCmd = await import("../src/files");
const vc = await import("../src/voice");

/* ---- location: "Locate Sri Shakti Theatre, Tirupur" must resolve to
   Sri Sakthi Cinemas (Tiruppur), not the similarly-named temple in Mettupalayam.
   This is the classic cross-transliteration case (shakti↔sakthi, tirupur↔tiruppur)
   — the scoring must absorb that noise offline, no research needed. ---- */
const sriSakthi = {
  name: "Sri Sakthi Cinemas, Sri Sakthi Theatre, 256, Union Mill Road, KPN Colony, Valipalayam, Tiruppur, Tamil Nadu, India",
  city: "Tiruppur",
  region: "Tamil Nadu",
  country: "India",
  latitude: 11.1042,
  longitude: 77.3437,
  address: "Sri Sakthi Cinemas, Sri Sakthi Theatre, 256, Union Mill Road, KPN Colony, Valipalayam, Tiruppur, Tamil Nadu, India",
  category: "cinema",
};
const meTupalayam = {
  name: "Sri Shakti Ayyappan Temple, Mettupalayam, Coimbatore, Tamil Nadu, India",
  city: "Mettupalayam",
  region: "Tamil Nadu",
  country: "India",
  latitude: 11.3021,
  longitude: 76.9446,
  address: "Sri Shakti Ayyappan Temple, Mettupalayam, Coimbatore, Tamil Nadu, India",
  category: "place_of_worship",
};
const ranked = li.scorePlaceCandidates("sri shakti theatre tirupur", "tirupur", [sriSakthi, meTupalayam]);
assert(ranked[0]?.candidate === sriSakthi, "messy-transliteration query ranks Sri Sakthi Cinemas (Tiruppur) first");
assert(ranked[0]!.score / 60 >= 0.25, "top candidate clears the 0.25 resolvePlace confidence bar");

/* ---- feedback capture: distinct keys, latest-wins conflicts ---- */
assert(mm.captureFeedback("I hate repetitive quizzes, I like guessing games.") === 2, "captures both EN prefs");
let prefs = mm.recallPreferences(10);
let texts = prefs.map((p) => p.text);
const isLike = (t: string) => /\blikes\b/.test(t);
assert(prefs.length === 2, "two distinct preferences kept");
assert(texts.some((t) => /dislikes/.test(t) && t.includes("repetitive quizzes")), "negative stored");
assert(texts.some((t) => isLike(t) && t.includes("guessing games")), "positive stored");
assert(new Set(prefs.map((p) => p.meta?.key)).size === 2, "distinct keys — no collide-and-overwrite");

assert(mm.captureFeedback("I like quizzes now.") === 1, "conflicting like captured");
prefs = mm.recallPreferences(10);
texts = prefs.map((p) => p.text);
const quizPrefs = texts.filter((t) => t.toLowerCase().includes("quiz"));
assert(quizPrefs.length === 1 && isLike(quizPrefs[0]), "latest wins on same topic (no duplicate)");

assert(mm.captureFeedback("我不喜欢重复的猜谜，我喜欢看故事。") === 2, "captures both ZH prefs");
const zh = mm.recallPreferences(10).map((p) => p.text);
const zhIsLike = (t: string) => /\blikes\b/.test(t);
assert(zh.some((t) => /dislikes/.test(t) && t.includes("猜谜")), "ZH negative stored");
assert(zh.some((t) => zhIsLike(t) && t.includes("看故事")), "ZH positive stored");
assert(!zh.some((t) => zhIsLike(t) && t.includes("猜谜")), "negated pattern never becomes a like");

/* ---- experience memory + novelty ---- */
mm.recordExperience("guessing game", "satisfied");
mm.recordExperience("guessing game", "satisfied");
mm.recordExperience("quiz", "satisfied");
const exp = mm.recentExperiences(10);
assert(exp.filter((e) => e.activity === "guessing game").length === 1, "consecutive repeats merge");
assert(mm.noveltyHint().includes("guessing game"), "novelty hint names the activity");

/* ---- active interaction state ---- */
const it = ix.startInteraction("guessing_game", "a mango", "user finds your secret");
assert(ix.getActiveInteraction()?.id === it.id, "interaction persisted");
ix.updateInteraction({ score: 3, difficulty: 4 });
assert(ix.getActiveInteraction()?.score === 3, "interaction updated");
assert(ix.formatInteraction(ix.getActiveInteraction()!).includes("guessing_game"), "format includes type");
const ended = ix.stopInteraction();
assert(ended?.id === it.id && ix.getActiveInteraction() === null, "interaction closed");
assert(ix.isCorrectionMeta("I meant quiz game"), "correction meta: I meant quiz game");
assert(ix.isCorrectionMeta("I wanted you to ask me the first question of a clues game"), "correction meta: first question");
assert(!ix.isCorrectionMeta("Paris"), "plain answer is not a correction");
const it2 = ix.startInteraction("trivia", "space", "ask quiz questions");
assert(ix.getActiveInteraction()?.asked?.length === 0 && ix.getActiveInteraction()?.history?.length === 0, "interaction starts with empty transcript");
assert(ix.getActiveInteraction()?.id === it2.id, "fresh interaction after close");
ix.stopInteraction();

/* ---- chart series normalization: labels/values stay paired, zeros are data ---- */
const cs = tl.normalizeChartSeries({
  labels: ["2021", "2011", "2001", ""],
  values: [73.8, 14.3, 43.1, 0],
});
assert(cs !== null && cs.length === 3, "empty label dropped, zero value kept");
assert(cs && cs[0].label === "2021" && cs[0].value === 73.8, "label/value pairs stay aligned");
assert(cs && cs.every((p) => p.label), "no blank labels");
assert(tl.normalizeChartSeries({}) === null, "missing arrays rejected");
assert(tl.normalizeChartSeries({ labels: ["only"], values: [100] }) === null, "single point rejected");
assert(tl.normalizeChartSeries({ labels: [1, 2, 3], values: ["10", "nope", 20] }).length === 2, "non-numeric value dropped");

/* ---- donut rounding: integer percentages always sum to 100 ---- */
for (const vals of [[60, 25, 15], [1, 1, 1], [0.4, 0.4, 0.4], [99.9, 0.05, 0.05], [7, 7, 7, 7, 7, 80]]) {
  const p = tl.donutPercent(vals);
  assert(p.length === vals.length && p.reduce((s, v) => s + v, 0) === 100, `donutPercent sums to 100 (${JSON.stringify(vals)})`);
  assert(p.every((v) => v >= 0), "donutPercent has no negative slices");
}

/* ---- chart intent gates: when to use inline data / reuse / horizontal ---- */
assert(tl.dataNumberCount("Show me a chart of 10,20,30,40") === 4, "bare number list detected as data");
assert(tl.dataNumberCount("Compare A 40, B 30, C 20.") === 3, "labeled comparisons detected");
assert(tl.dataNumberCount("from 2020 to 2026") === 0, "years alone are not data");
assert(tl.dataNumberCount("2021 is 73.8 million, growth 14.3% from 2001 to 2011") === 2, "decimals count, years excluded");
assert(tl.chartRequestIntent("Make it horizontal").horizontal, "horizontal modifier detected");
assert(tl.chartRequestIntent("Rank these values").horizontal, "rank implies horizontal bars");
assert(tl.chartRequestIntent("Show as a percentage chart").percent, "percent intent detected");
assert(tl.chartRequestIntent("use a pie chart").pie && !tl.chartRequestIntent("use a pie chart").percent, "pie detected separately from percent");
assert(tl.isChartReference("Show that as a chart"), "'that' resolves as a modifier");
assert(tl.isChartReference("Change it to a line chart"), "'change it' resolves as a modifier");
assert(!tl.isChartReference("Show a chart comparing Apple and Microsoft revenue"), "long fresh subject is not a modifier");
assert(!tl.isChartReference("Chart of India"), "short fresh subject without modifier words is not a modifier");

/* ---- active model selection switches provider order ---- */
const pv = await import("../src/providers");
assert(pv.providerOrder(mem.DEFAULT_SETTINGS)[0] === "ollama", "default order starts with local Ollama");
const withGeminiKey = {
  ...mem.DEFAULT_SETTINGS,
  activeProvider: "gemini" as const,
  providers: { ...mem.DEFAULT_SETTINGS.providers, gemini: { key: "test", model: "gemini-3.5-flash-lite" } },
};
assert(pv.providerOrder(withGeminiKey).join(",") === "gemini,ollama,groq", "active provider moves first and keeps fallbacks");
assert(
  pv.providerOrder({ ...mem.DEFAULT_SETTINGS, activeProvider: "nope" as never })[0] === "ollama",
  "invalid active provider falls back to default order"
);
/* legacy local config hidden in the Groq slot moves to Ollama */
store.set(
  "rooki.settings.v1",
  JSON.stringify({
    providers: { groq: { key: "ollama", model: "qwen3.5:2b-q4_K_M", baseUrl: "http://127.0.0.1:11434/v1" } },
  })
);
const migrated = mem.loadSettings();
assert(
  migrated.providers.ollama.model === "qwen3.5:2b-q4_K_M" &&
    migrated.providers.ollama.baseUrl === "http://127.0.0.1:11434/v1" &&
    !migrated.providers.groq.key &&
    migrated.activeProvider === "ollama",
  "legacy local groq-slot config migrates to Ollama"
);

/* ---- scheduler accepts a future clock time today (hour/minute only) ---- */
const target = new Date(Date.now() + 3600000);
const created = await tl.executeTool(
  tl.toolByName("scheduler.create")!,
  { title: "call mom", trigger: { kind: "once", hour: target.getHours(), minute: target.getMinutes() } },
  {} as never
);
assert(created.ok && created.summary.includes("call mom"), "scheduler.create accepts hour/minute");
const tasks = sc.listTasks({ status: ["scheduled"] });
assert(tasks.length === 1 && Math.abs((tasks[0].nextRunAt ?? 0) - target.getTime()) <= 60000, "task lands at the requested clock time");
const past = await tl.executeTool(
  tl.toolByName("scheduler.create")!,
  { title: "nope", trigger: { kind: "once", dayOffset: 0, hour: 0, minute: 0 } },
  {} as never
);
if (new Date().getHours() > 0) assert(!past.ok, "past clock time today is rejected");
sc.cancelTask(tasks[0].id);

/* ---- audio/brightness percent aliases: never silently default to 0 ---- */
assert(tl.percentArg({ value: 42 }) === 42, "value alias maps to percent");
assert(tl.percentArg({ percent: "75" }) === 75, "percent string maps to number");
assert(tl.percentArg({ level: -5 }) === 0 && tl.percentArg({ pct: 150 }) === 100, "percent clamps 0-100");
assert(tl.percentArg({ pct: "abc" }) === null && tl.percentArg({}) === null, "missing/invalid percent is rejected, not 0");

/* ---- small-model normalization: flat args, pm hour, interaction aliases ---- */
const flat = await tl.executeTool(
  tl.toolByName("scheduler.create")!,
  { title: "flat", hour: 23, minute: 59, dayOffset: 1 },
  {} as never
);
assert(flat.ok && flat.summary.includes("flat"), "scheduler.create accepts flat args without trigger wrapper");
if (flat.ok) sc.cancelTask((flat.data as { id: string }).id);
const pmTask = await tl.executeTool(
  tl.toolByName("scheduler.create")!,
  { title: "tea", trigger: { kind: "once", hour: 5, minute: 0 } },
  { userText: "remind me at 5 pm" } as never
);
assert(pmTask.ok && new Date((pmTask.data as { when: number }).when).getHours() === 17, "5 pm stays 17:00 even if the model sends hour 5");
if (pmTask.ok) sc.cancelTask((pmTask.data as { id: string }).id);
/* ---- snooze "tomorrow" keeps the original clock time on the next day ---- */
const snTask = await tl.executeTool(
  tl.toolByName("scheduler.create")!,
  { title: "stretch", trigger: { kind: "once", hour: target.getHours(), minute: target.getMinutes() } },
  {} as never
);
assert(snTask.ok, "snooze test reminder created");
const sn = await tl.executeTool(
  tl.toolByName("scheduler.snooze")!,
  { taskId: (snTask.data as { id: string }).id, until: "tomorrow" },
  {} as never
);
const snRow = sn.ok ? sc.getTask((snTask.data as { id: string }).id) : undefined;
const snWhen = new Date(snRow?.nextRunAt ?? 0);
const expectedDay = new Date();
expectedDay.setDate(expectedDay.getDate() + 1);
assert(
  sn.ok && snRow?.nextRunAt! > Date.now() &&
    snWhen.getHours() === target.getHours() && snWhen.getMinutes() === target.getMinutes() &&
    snWhen.toDateString() === expectedDay.toDateString(),
  "snooze tomorrow keeps the same clock time next day"
);
if (snRow) sc.cancelTask(snRow.id);

/* ---- secrets never enter conversation memory ---- */
const memBefore = mem.loadMemories().length;
mem.rememberExchange({ memoryOn: true } as never, "my password is hunter2", "noted");
assert(mem.loadMemories().length === memBefore, "password exchange is not stored in memory");

/* ---- model analysis must never be spoken as the reply ---- */
assert(pl.isMetaResponse("User asked 'Can you hear me?' which could mean checking audio capability"), "thinking leak rejected");
assert(pl.isMetaResponse("Clarifying the user's intent since ambiguous"), "clarification analysis rejected");
assert(!pl.isMetaResponse("Yes, I can hear you clearly."), "direct answer accepted");
assert(!pl.isMetaResponse("Could you clarify which song you want?"), "short clarification question accepted");

/* ---- interface control + image search parsing/tools ---- */
assert(tl.toolByName("ui.control") && tl.toolByName("images.search"), "interface and image tools registered");
assert(ui.parseUiCommand({ action: "open", target: "research results" })?.target === "research", "target phrase maps to research tab");
assert(ui.parseUiCommand({ tab: "images" })?.action === "show" && ui.parseUiCommand({ tab: "images" })?.target === "images", "bare tab arg defaults to show");
assert(ui.parseUiCommand({ action: "switch", panel: "calendar" })?.target === "calendar", "switch panel calendar maps");
assert(ui.parseUiCommand({ action: "close" })?.target === "all", "bare close closes panels");
assert(ui.parseUiCommand({ action: "show", target: "research on climate" }) === null, "unrelated research request is not hijacked as a tab switch");
assert(ui.parseUiPhrase("switch to the images tab")?.target === "images", "fast phrase switches to images tab");
assert(ui.parseUiPhrase("show research results")?.target === "research", "fast phrase shows research results");
assert(ui.parseUiPhrase("open settings")?.target === "settings", "fast phrase opens settings");
assert(ui.parseUiPhrase("close the calendar tab")?.action === "close" && ui.parseUiPhrase("close the calendar tab")?.target === "calendar", "fast phrase closes calendar tab");
assert(ui.parseUiPhrase("show research on climate change") === null, "fast phrase does not hijack research on a topic");
assert(ui.parseImagePhrase("show me the most relevant images for this result")?.query === "", "images phrase uses current result when no topic given");
assert(ui.parseImagePhrase("show images of the Eiffel Tower")?.query === "Eiffel Tower", "images phrase extracts the topic");
assert(ui.parseImagePhrase("show research on climate") === null, "non-image show phrase is not treated as images");
assert(rs.imageSearchQuery("Who is the current chief minister of Tamil Nadu?") === "chief minister tamil nadu", "image query strips question filler");
assert(
  rs.similarSearchQuery({ url: "https://example.com/a.jpg", thumb: "", title: "Chief Minister of Tamil Nadu" }) === "chief minister tamil nadu",
  "similar image query uses candidate title without filler"
);
const mkSrc = (name: string, url: string) => ({ name, url, domain: new URL(url).hostname, kind: { en: "web", zh: "web" }, excerpt: "", time: "00:00:00" });
const mergedSearch = rs.mergeSearchResults([
  [mkSrc("A", "https://example.com/a"), mkSrc("Shared", "https://www.example.org/x/")],
  [mkSrc("B", "https://bing.example/b"), mkSrc("Shared dup", "https://example.org/x")],
]);
assert(
  mergedSearch.length === 3 &&
    mergedSearch[0].name === "A" &&
    mergedSearch[1].name === "B" &&
    mergedSearch[2].name === "Shared",
  "combined search merges backends round-robin and dedupes urls"
);
const noUi = await tl.executeTool(tl.toolByName("ui.control")!, {}, {} as never);
assert(!noUi.ok && !!noUi.summary, "ui.control without a target fails honestly");
const noImg = await tl.executeTool(tl.toolByName("images.search")!, {}, { lang: "en" } as never);
assert(!noImg.ok && !!(noImg.error || noImg.summary), "images.search without a query or result fails honestly");

/* ---- cursor/screen command parsing + tools ---- */
for (const t of ["cursor.get", "cursor.move", "cursor.click", "cursor.scroll", "cursor.drag", "screen.look"]) {
  assert(!!tl.toolByName(t), `cursor/screen tool registered: ${t}`);
}
assert(cur.parseCursorPhrase("where is the cursor?")?.tool === "cursor.get", "cursor position phrase");
assert(cur.parseCursorPhrase("move the cursor to the top right")?.args.position === "top-right", "cursor named position");
assert(cur.parseCursorPhrase("move the mouse to 300, 200")?.args.x === 300, "cursor coordinates");
assert(cur.parseCursorPhrase("move the cursor left by 50")?.args.dx === -50, "cursor relative move");
assert(cur.parseCursorPhrase("click the Send button")?.args.name === "send", "click named control");
assert(cur.parseCursorPhrase("double click at 100 200")?.args.clicks === 2, "double click coords");
assert(cur.parseCursorPhrase("right click the image")?.args.button === "right", "right click target");
assert(cur.parseCursorPhrase("scroll down 4")?.args.amount === 4, "scroll amount");
assert(cur.parseCursorPhrase("drag from 10 20 to 300 400")?.args.y2 === 400, "drag coordinates");
assert(cur.parseCursorPhrase("show research on climate") === null, "non-cursor phrase not hijacked");
const badClick = await tl.executeTool(tl.toolByName("cursor.click")!, { name: "zzzznotarealbutton" }, {} as never);
assert(!badClick.ok && !!badClick.error, "missing screen control fails honestly");

/* ---- desktop app control phrase parsing ---- */
assert(apps.parseAppPhrase("open notepad")?.tool === "app.open" && apps.parseAppPhrase("open notepad")?.args.name === "notepad", "app open phrase");
assert(apps.parseAppPhrase("open the app calculator")?.args.name === "calculator", "app open phrase strips app prefix");
assert(apps.parseAppPhrase("close chrome")?.tool === "app.close", "app close phrase");
assert(apps.parseAppPhrase("switch to spotify")?.tool === "app.focus", "app focus phrase");
assert(apps.parseAppPhrase("what apps are open")?.tool === "app.list", "app list phrase");
assert(apps.parseAppPhrase("open the research tab") === null, "panel phrase is not treated as desktop app");
assert(apps.parseAppPhrase("open https://example.com") === null, "url is not treated as app");
assert(apps.parseAppPhrase("show research on climate") === null, "research phrase not hijacked");

/* ---- system file/folder command parsing + tools ---- */
for (const t of [
  "files.drives",
  "files.desktop",
  "files.list",
  "files.search",
  "files.recent",
  "files.read",
  "files.open",
  "files.mkdir",
  "files.write",
  "files.move",
  "files.copy",
  "files.delete",
]) {
  assert(!!tl.toolByName(t), `file tool registered: ${t}`);
}
assert(fileCmd.parseFilePhrase("what drives are on my system")?.tool === "files.drives", "drives phrase");
assert(fileCmd.parseFilePhrase("list files in D:\\projects")?.tool === "files.list" && fileCmd.parseFilePhrase("list files in D:\\projects")?.args.path === "D:\\projects", "list folder phrase");
assert(fileCmd.parseFilePhrase("list files on C drive")?.args.path === "C:\\", "drive root phrase");
assert(fileCmd.parseFilePhrase("read file C:\\Windows\\win.ini")?.tool === "files.read" && fileCmd.parseFilePhrase("read file C:\\Windows\\win.ini")?.args.path === "C:\\Windows\\win.ini", "read file phrase");
assert(fileCmd.parseFilePhrase("find files named report.pdf in D:\\docs")?.tool === "files.search", "find file phrase");
assert(fileCmd.parseFilePhrase("find files named report.pdf in D:\\docs")?.args.query === "report.pdf", "find file query");
assert(fileCmd.parseFilePhrase("find files named report.pdf in D:\\docs")?.args.path === "D:\\docs", "find file scope");
assert(fileCmd.parseFilePhrase("create folder D:\\projects\\notes")?.tool === "files.mkdir" && fileCmd.parseFilePhrase("create folder D:\\projects\\notes")?.args.path === "D:\\projects\\notes", "mkdir phrase");
assert(fileCmd.parseFilePhrase("create folder notes in D:\\projects")?.args.path === "D:\\projects\\notes", "mkdir in folder phrase");
assert(fileCmd.parseFilePhrase("write hello world to D:\\projects\\note.txt")?.tool === "files.write", "write phrase");
assert(fileCmd.parseFilePhrase("write hello world to D:\\projects\\note.txt")?.args.content === "hello world", "write content");
assert(fileCmd.parseFilePhrase("write hello world to D:\\projects\\note.txt")?.args.path === "D:\\projects\\note.txt", "write path");
assert(fileCmd.parseFilePhrase("append more text to D:\\projects\\note.txt")?.args.append === true, "append phrase");
assert(fileCmd.parseFilePhrase("rename D:\\projects\\a.txt to b.txt")?.tool === "files.move", "rename/move phrase");
assert(fileCmd.parseFilePhrase("rename D:\\projects\\a.txt to b.txt")?.args.destination === "b.txt", "rename destination");
assert(fileCmd.parseFilePhrase("copy D:\\projects\\a.txt to D:\\backup")?.tool === "files.copy", "copy phrase");
assert(fileCmd.parseFilePhrase("open file D:\\projects\\note.txt")?.tool === "files.open", "open file phrase");
assert(fileCmd.parseFilePhrase("open folder D:\\projects\\notes")?.tool === "files.open", "open folder phrase");
assert(fileCmd.parseFilePhrase("tell me a joke") === null, "unrelated phrase not hijacked as file command");

/* ---- voice loop: live speech tracking, stale callbacks, queued speech, echo guard ---- */
interface FakeUtt {
  text: string;
  rate: number;
  pitch: number;
  voice: unknown;
  onstart?: () => void;
  onend?: () => void;
  onerror?: () => void;
}
const fakeSpoken: FakeUtt[] = [];
class FakeSpeechUtterance implements FakeUtt {
  text: string;
  lang = "";
  rate = 1;
  pitch = 1;
  voice: unknown = null;
  onstart?: () => void;
  onend?: () => void;
  onerror?: () => void;
  constructor(text: string) {
    this.text = text;
  }
}
(globalThis as unknown as { SpeechSynthesisUtterance: typeof FakeSpeechUtterance }).SpeechSynthesisUtterance =
  FakeSpeechUtterance;
const fakeWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
fakeWindow.speechSynthesis = {
  getVoices: () => [],
  resume: () => {},
  cancel: () => {},
  speak: (u: FakeUtt) => {
    fakeSpoken.push(u);
    u.onstart?.();
  },
};
fakeWindow.setTimeout = globalThis.setTimeout.bind(globalThis);
fakeWindow.clearTimeout = globalThis.clearTimeout.bind(globalThis);
(globalThis as unknown as { requestAnimationFrame: () => number }).requestAnimationFrame = () => 0;
(globalThis as unknown as { cancelAnimationFrame: (id: number) => void }).cancelAnimationFrame = () => {};
let staleEnds = 0;
let liveEnds = 0;
let queuedEnds = 0;
assert(vc.speak("first line", "en", undefined, () => staleEnds++) === true, "voice speak starts");
const firstUtt = fakeSpoken[fakeSpoken.length - 1];
assert(vc.isSpeaking(), "speaking tracked while live");
vc.speak("second line", "en", undefined, () => liveEnds++);
const secondUtt = fakeSpoken[fakeSpoken.length - 1];
firstUtt.onend?.();
assert(staleEnds === 0 && liveEnds === 0 && vc.isSpeaking(), "stale speech callback ignored after replace");
secondUtt.onend?.();
assert(liveEnds === 1 && !vc.isSpeaking(), "real speech end fires once and clears speaking");
vc.speakQueued("Reminder time", "en", () => queuedEnds++);
assert(vc.isSpeaking(), "queued reminder tracked as speaking");
const queuedUtt = fakeSpoken[fakeSpoken.length - 1];
queuedUtt.onstart?.();
queuedUtt.onend?.();
assert(queuedEnds === 1 && !vc.isSpeaking(), "queued speech completion fires");
assert(vc.looksLikeSpokenEcho("I paused the music", "I paused the music for you") === true, "own speech echo ignored");
assert(vc.looksLikeSpokenEcho("stop", "I paused the music for you") === false, "short interrupt not treated as echo");

console.log("selfcheck OK");