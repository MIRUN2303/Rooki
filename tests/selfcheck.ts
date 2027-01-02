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
const gl = await import("../src/goal");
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
/* explicit game/quiz requests replace stale activities deterministically */
assert(ix.parseGameStart("play a quiz game")?.type === "trivia", "play a quiz game parses to trivia");
assert(ix.parseGameStart("ask me random questions")?.type === "trivia", "random questions parses to trivia");
assert(ix.parseGameStart("ask me trivia about space")?.theme === "space", "game theme extracted");
assert(ix.parseGameStart("let's play a guessing game")?.type === "guessing_game", "guessing game parses");
assert(ix.parseGameStart("switch to riddles")?.type === "riddle", "switch to riddle parses");
assert(ix.parseGameStart("what is my name?") === null, "plain question is not a game start");
assert(ix.parseGameStart("stop the quiz") === null, "stop request is not a game start");
/* stale game context must never swallow small talk or a new question */
assert(ix.isInteractionInterrupt("How is your day going?"), "small talk interrupts an active game");
assert(ix.isInteractionInterrupt("What is the capital of France?"), "unrelated question interrupts an active game");
assert(ix.isInteractionInterrupt("what's my name?"), "identity question interrupts an active game");
assert(!ix.isInteractionInterrupt("Paris"), "plain answer continues the game");
assert(!ix.isInteractionInterrupt("is it a fruit?"), "yes/no game question continues the game");
assert(!ix.isInteractionInterrupt("give me a hint"), "hint request continues the game");
assert(!ix.isInteractionInterrupt("I think it is a mango"), "guess continues the game");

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
assert(!pv.anyProviderConfigured(mem.DEFAULT_SETTINGS), "fresh install starts with no provider connected");
assert(
  pv.providerConfigured(
    { ...mem.DEFAULT_SETTINGS, providers: { ...mem.DEFAULT_SETTINGS.providers, ollama: { key: "", model: "my-model", baseUrl: "http://127.0.0.1:11434/v1" } } },
    "ollama"
  ),
  "local model becomes ready once the user picks their own model"
);
const withGeminiKey = {
  ...mem.DEFAULT_SETTINGS,
  activeProvider: "gemini" as const,
  providers: { ...mem.DEFAULT_SETTINGS.providers, gemini: { key: "test", model: "gemini-3.5-flash-lite" } },
};
const withGeminiAndOllama = {
  ...withGeminiKey,
  providers: {
    ...withGeminiKey.providers,
    ollama: { key: "", model: "qwen3.5:2b-q4_K_M", baseUrl: "http://127.0.0.1:11434/v1" },
  },
};
assert(
  pv.providerOrder(withGeminiAndOllama).join(",") === "gemini",
  "explicitly selected provider is used alone — no silent Ollama fallback"
);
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
  migrated.providers.ollama.model === "qwen2.5:3b-instruct-q4_K_M" &&
    migrated.providers.ollama.baseUrl === "http://127.0.0.1:11434/v1" &&
    !migrated.providers.groq.key &&
    migrated.activeProvider === "ollama",
  "legacy local groq-slot config migrates to Ollama + lightweight model"
);
store.set("rooki.settings.v1", JSON.stringify({ ttsVoice: "en_US-ryan-high", audioInputDeviceId: "mic1" }));
const migratedVoice = mem.loadSettings();
assert(
  migratedVoice.ttsVoice === "en_US-ryan-high" && migratedVoice.audioInputDeviceId === "mic1",
  "voice and audio device settings survive migration"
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

/* ---- memory + identity system ---- */
const baseSettings = mem.loadSettings();
assert(
  mem.loadPermanent().some((p) => p.text === `The user's name is ${baseSettings.masterName}.`),
  "loadSettings seeds permanent identity"
);
assert(mem.detectIdentityUpdate("my name is Arjun")?.masterName === "Arjun", "my name is X parsed");
assert(mem.detectIdentityUpdate("change my name to Arjun")?.masterName === "Arjun", "change my name to X parsed");
assert(mem.detectIdentityUpdate("call me Boss")?.nickname === "Boss", "call me X parsed as nickname");
assert(mem.detectIdentityUpdate("I am your creator and master") === null, "statement is not parsed as a name");
let renamed = "";
const rememberTool = tl.toolByName("memory.remember")!;
const trName = await tl.executeTool(
  rememberTool,
  { content: "my name is Arjun" },
  { settings: baseSettings, onNameChange: (n: string) => void (renamed = n) } as never
);
assert(trName.ok && renamed === "Arjun", "memory.remember name change updates settings callback");
const trNick = await tl.executeTool(
  rememberTool,
  { content: "call me Boss" },
  { settings: baseSettings } as never
);
assert(
  trNick.ok && mem.loadMemories().some((m) => m.meta?.key === "nickname" && /Boss/.test(m.text)),
  "nickname stored as durable identity memory"
);
assert(mem.memoryRecall("nickname").some((m) => /nickname/i.test(m.text)), "nickname recalled");
assert(mem.memoryRecall("name").some((m) => /user's name is/i.test(m.text)), "permanent identity recalled");
const expSave = mem.storeSmartMemory("I am your creator and master.", { explicit: true });
assert(
  !!expSave?.item && expSave.item.text.includes("creator and master") && expSave.item.meta?.memoryType === "permanent",
  "explicit save stores a durable fact"
);
const memCtx = mem.retrieveContext("anything", baseSettings);
assert(memCtx.perm.length >= 2, "permanent identity in retrieved context");
assert(mem.compactMemory(memCtx).includes("nickname"), "compact memory includes nickname identity");
const trRecall = await tl.executeTool(tl.toolByName("memory.recall")!, { query: "user name" }, {} as never);
assert(trRecall.ok && JSON.stringify(trRecall.data).includes("The user's name is"), "memory.recall includes permanent identity");
assert(
  mem.memoryRecall("do you remember my name").some((m) => m.text === `The user's name is ${baseSettings.masterName}.`),
  "name question recalls permanent identity without relying on a model"
);
assert(
  !mem.memoryRecall("do you remember my friend's company").some((m) => /user's name is/i.test(m.text)),
  "unrelated recall does not drag in the user's name"
);
mem.storeSmartMemory("My friend works at Zoho.", { explicit: true });
assert(
  mem.memoryRecall("do you remember my friend's company").some((m) => /Zoho/.test(m.text)),
  "shared fact recalled by topic"
);
/* memory is shared across providers: switching model never changes the store */
mem.saveSettings({
  ...baseSettings,
  activeProvider: "groq",
  providers: { ...baseSettings.providers, groq: { key: "test-key", model: "test-model" } },
});
assert(
  mem.loadPermanent().some((p) => p.text === `The user's name is ${baseSettings.masterName}.`),
  "identity survives provider switch"
);
assert(mem.memoryRecall("do you remember my friend's company").some((m) => /Zoho/.test(m.text)), "facts survive provider switch");
mem.saveSettings(baseSettings);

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
assert(apps.parseAppPhrase("open chrome and go to example.com") === null, "compound computer task goes to the AI loop");
assert(apps.parseAppPhrase("open chrome and go to youtube") === null, "compound open+go task is not a single app.open");
assert(tl.toolByName("computer.use") && tl.CATALOG.includes("computer.use"), "computer.use loop tool is registered and advertised to the brain");
assert(apps.parseAppPhrase("show research on climate") === null, "research phrase not hijacked");
assert(
  apps.parseBrowserPhrase("open Google Map in Chrome")?.url === "https://www.google.com/maps" &&
    apps.parseBrowserPhrase("open Google Map in Chrome")?.browser === "chrome",
  "web app phrase picks site and requested browser"
);
assert(apps.parseBrowserPhrase("open youtube")?.url === "https://www.youtube.com", "web site phrase resolves");
assert(apps.defaultBrowserFor("https://www.google.com") === "chrome", "generic browsing defaults to chrome");
assert(apps.defaultBrowserFor("https://music.youtube.com/watch?v=x") === "brave", "music site defaults to brave");
assert(apps.defaultBrowserFor("https://open.spotify.com/playlist/1") === "brave", "spotify defaults to brave");
assert(apps.defaultBrowserFor("https://example.com", "music") === "brave", "music purpose defaults to brave");
assert(apps.parseBrowserPhrase("open youtube music")?.browser === "brave", "music site phrase picks brave");
assert(apps.parseBrowserPhrase("open youtube")?.browser === undefined, "non-music phrase leaves browser to chrome default");
assert(apps.parseBrowserPhrase("open google map in the browser")?.url === "https://www.google.com/maps", "browser word does not block site phrase");
assert(apps.parseBrowserPhrase("open notepad") === null, "desktop app is not a web site phrase");
assert(apps.parseBrowserPhrase("open the research tab") === null, "panel is not a web site phrase");
assert(apps.parseBrowserPhrase("open best restaurants in chennai") === null, "free-form search stays with the brain");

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

/* ---- goal engine: parse, safety gate, fresh-screen done proof, draw pipeline ---- */
const gDraw = gl.parseGoalCommand("draw a house");
assert(gDraw?.kind === "draw" && gDraw.goal === "house", "draw goal parse");
assert(gl.parseGoalCommand("paint me a cat")?.goal === "cat", "paint goal parse");
assert(gl.parseGoalCommand("order a pizza")?.kind === "order", "order goal parse");
assert(gl.parseGoalCommand("buy headphones")?.kind === "order", "buy goal parse");
assert(gl.parseGoalCommand("goal: open notepad and type hello")?.kind === "computer", "explicit goal parse");
assert(gl.parseGoalCommand("goal: draw a tree")?.kind === "draw", "nested explicit draw goal");
assert(gl.parseGoalCommand("how do I draw a house") === null, "question not hijacked as goal");
assert(gl.parseGoalCommand("order of operations") === null, "order-of phrase not hijacked");
assert(gl.parseGoalCommand("tell me a joke") === null, "unrelated phrase not a goal");
assert(gl.riskyAction({ tool: "cursor.click", args: { name: "Place order" } }) !== null, "place order gated");
assert(gl.riskyAction({ tool: "cursor.click", args: { name: "Buy Now" } }) !== null, "buy now gated");
assert(gl.riskyAction({ tool: "cursor.click", args: { name: "Add to cart" } }) === null, "add to cart allowed");
assert(gl.riskyAction({ tool: "files.delete", args: { path: "x" } }) !== null, "delete gated");
assert(gl.riskyAction({ tool: "keyboard.type", args: { text: "place order" } }) !== null, "typed purchase gated");
assert(gl.observationContains({ activeWindow: "Shop", text: "Order confirmed #123", elements: [] }, "order confirmed"), "done evidence found");
assert(!gl.observationContains({ activeWindow: "Shop", text: "Cart", elements: [] }, "order confirmed"), "absent evidence rejected");
assert(gl.observationContains({ activeWindow: "WhatsApp", text: "x Sithappuuuu....... click here for contact info", elements: [] }, "Sithappuuu"), "OCR header text matches fuzzy contact");
assert(gl.observationContains({ activeWindow: "Shop", text: "Order confirmed #123", elements: [] }, "the order is confirmed"), "filler-tolerant evidence matches");
assert(!gl.observationContains({ activeWindow: "Shop", text: "Cart empty", elements: [] }, "the order is confirmed"), "absent evidence rejected with tolerance");
assert(gl.formatObservation({ activeWindow: "WhatsApp", text: "Amma\nYesterday", elements: [] }).includes("Amma"), "formatObservation shows OCR text");

const fallback = gl.fallbackStrokes("a house");
assert(fallback.length >= 8, "house fallback strokes");
assert(fallback.every((s) => s.points.every((p) => p[0] >= 0 && p[0] <= 100 && p[1] >= 0 && p[1] <= 100)), "strokes normalized 0-100");
const norm = gl.normalizeStrokes({ strokes: [{ color: "#f00", width: 99, points: [[10, 10], [200, -5]] }] });
assert(norm.length === 1 && norm[0].width === 24 && norm[0].points[1][0] === 100 && norm[0].points[1][1] === 0, "stroke clamping");

interface LoopObs {
  activeWindow: string;
  text: string;
  elements: { name?: string; type?: string; x?: number; y?: number }[];
}
const obsList: LoopObs[] = [
  { activeWindow: "Store", text: "Search", elements: [{ name: "Search", type: "Edit", x: 5, y: 5 }] },
  { activeWindow: "Store", text: "Item found", elements: [{ name: "Add to cart", type: "Button", x: 20, y: 20 }] },
  { activeWindow: "Store", text: "Cart has item", elements: [{ name: "Place order", type: "Button", x: 30, y: 30 }] },
  { activeWindow: "Store", text: "Order confirmed #42", elements: [{ name: "Order confirmed #42", type: "Text" }] },
];
let stage = 0;
const acts: string[] = [];
const decisions = [
  { type: "act" as const, action: { tool: "keyboard.type", args: { text: "widget" } } },
  { type: "act" as const, action: { tool: "cursor.click", args: { name: "Add to cart" } } },
  { type: "act" as const, action: { tool: "cursor.click", args: { name: "Place order" } } },
  { type: "done" as const, summary: "Ordered widget", evidence: "Order confirmed #42" },
];
const loopSession = { goal: "order a widget", kind: "order" as const, history: [], pending: null, cancelled: false };
const io = {
  observe: async () => obsList[Math.min(stage, obsList.length - 1)],
  act: async (a: { tool: string; args: Record<string, unknown> }) => {
    acts.push(`${a.tool}:${JSON.stringify(a.args)}`);
    stage++;
    return { ok: true, summary: "acted" };
  },
  decide: async () => decisions.shift() ?? { type: "fail" as const, reason: "no decision left" },
};
const o1 = await gl.runGoal(loopSession, io);
assert(o1.status === "needs-confirm" && o1.reason.includes("Place order"), "purchase click pauses for confirmation");
assert(acts.length === 2 && !acts.some((a) => a.includes("Place order")), "risky click not executed before confirmation");
assert(loopSession.pending?.action.tool === "cursor.click", "pending action stored");
const o2 = await gl.runGoal(loopSession, io, { confirmPending: true });
assert(o2.status === "done" && o2.summary === "Ordered widget", "goal finishes after confirmation with visible evidence");
assert(acts.length === 3 && acts[2].includes("Place order"), "pending click executed once after confirmation");
assert(loopSession.history.length === 3 && loopSession.history.every((s) => s.seen), "each action verified against fresh screen");

const cancelSession = { goal: "x", kind: "computer" as const, history: [], pending: null, cancelled: true };
const cancelOut = await gl.runGoal(cancelSession, {
  ...io,
  observe: async () => {
    throw new Error("should not observe after cancel");
  },
});
assert(cancelOut.status === "cancelled", "cancelled goal stops immediately");

/* when the AI returns an unusable decision, the loop re-reads the screen and asks it again */
let retryObserves = 0;
let retryDecides = 0;
const retrySession = { goal: "go to example.com in chrome", kind: "computer" as const, history: [], pending: null, cancelled: false };
const retryOut = await gl.runGoal(retrySession, {
  observe: async () => {
    retryObserves++;
    return { activeWindow: "Chrome", text: "Chrome", elements: [] };
  },
  act: async () => ({ ok: true }),
  decide: async () => {
    retryDecides++;
    if (retryDecides === 1) return { type: "fail", reason: "the model did not return a usable action" };
    return { type: "done", summary: "Google is open", evidence: "Chrome" };
  },
});
assert(retryOut.status === "done" && retryDecides === 2 && retryObserves >= 2, "unusable decision re-reads the screen and lets the AI decide again");

/* task continuation + asking the user before deciding */
let answerChoice: string | undefined;
const askSession = { goal: "buy headphones", kind: "computer" as const, history: [], pending: null, cancelled: false };
const askOut = await gl.runGoal(askSession, {
  observe: async () => ({ activeWindow: "Store", text: "Store", elements: [] }),
  act: async () => ({ ok: true }),
  decide: async () => ({ type: "ask" as const, question: "Which one should I pick?", options: ["Black", "White"] }),
});
const askInfo = askOut.status === "needs-input" ? askOut : null;
assert(!!askInfo && askInfo.question === "Which one should I pick?" && askInfo.options.length === 2, "goal stops and asks the user when it needs a choice");
assert(askSession.asked?.question === "Which one should I pick?", "question stored on the session");
gl.rememberGoalState(askSession, askOut.status);
const recalled = gl.recallGoalState();
assert(recalled?.asked?.question === "Which one should I pick?", "remembered task carries the pending question");
assert(gl.goalStateContext().includes("Which one should I pick?"), "task context exposes the pending question");
const resumed = {
  goal: "buy headphones",
  kind: "computer" as const,
  history: recalled!.history,
  pending: null,
  asked: recalled!.asked ?? null,
  cancelled: false,
};
const ansOut = await gl.runGoal(
  resumed,
  {
    observe: async () => ({ activeWindow: "Store", text: "Store", elements: [] }),
    act: async () => ({ ok: true }),
    decide: async (ctx) => {
      if (ctx.choice) {
        answerChoice = ctx.choice;
        return { type: "done" as const, summary: "Picked White", evidence: "Store" };
      }
      return { type: "fail" as const, reason: "choice missing" };
    },
  },
  { answer: "the white one" }
);
assert(
  ansOut.status === "done" && !!answerChoice && answerChoice.includes("the white one") && answerChoice.includes("Black | White"),
  "user's reply resumes the task as the chosen option"
);
assert(resumed.asked === null, "question cleared after the user answered");

/* long tasks keep going past the old 12-step cutoff, still capped when it truly can't finish */
let longSteps = 0;
const longOut = await gl.runGoal(
  { goal: "long task", kind: "computer" as const, history: [], pending: null, cancelled: false },
  {
    observe: async () => ({ activeWindow: "App", text: "still working", elements: [] }),
    act: async () => {
      longSteps++;
      return { ok: true, summary: "acted" };
    },
    decide: async () =>
      longSteps < 15
        ? { type: "act" as const, action: { tool: "cursor.move", args: { x: longSteps, y: 1 } } }
        : { type: "done" as const, summary: "finished", evidence: "still working" },
  }
);
assert(longOut.status === "done" && longSteps === 15, "long task continues past 12 steps");
let cappedSteps = 0;
const cappedOut = await gl.runGoal(
  { goal: "stuck task", kind: "computer" as const, history: [], pending: null, cancelled: false },
  {
    maxSteps: 3,
    observe: async () => ({ activeWindow: "App", text: "stuck", elements: [] }),
    act: async () => ({ ok: true }),
    decide: async () => {
      cappedSteps++;
      return { type: "act" as const, action: { tool: "cursor.move", args: { x: cappedSteps % 5, y: 1 } } };
    },
  }
);
assert(cappedOut.status === "stopped" && cappedSteps === 3, "step cap still stops a long task");

/* a repeated no-op action is nudged once then stopped instead of looping to the cap */
let repeatActs = 0;
let repeatChoices = 0;
const repeatSession = { goal: "open google map in chrome", kind: "computer" as const, history: [], pending: null, cancelled: false };
const repeatOut = await gl.runGoal(repeatSession, {
  observe: async () => ({ activeWindow: "Chrome", text: "New Tab", elements: [] }),
  act: async () => {
    repeatActs++;
    return { ok: true };
  },
  decide: async (ctx) => {
    if (ctx.choice) repeatChoices++;
    return { type: "act" as const, action: { tool: "app.open", args: { name: "google map in chrome" } } };
  },
});
assert(
  repeatOut.status === "failed" && repeatActs === 1 && repeatChoices === 1 && repeatOut.steps === 1,
  "repeated no-op step is nudged once and stopped without looping"
);
assert(repeatOut.status === "failed" && !!repeatOut.question, "stuck task asks the user for guidance");
assert(
  !!repeatSession.asked?.openEnded && gl.isTaskAnswer("click the paperclip icon on the right", repeatSession.asked),
  "free-form guidance replies resume a stuck task question"
);

/* a series of tasks runs one part at a time: each part is verified done before the next starts */
const seriesGoal = "open chrome and go to youtube, then search lofi";
const seriesTasks = gl.splitTaskSeries(seriesGoal);
assert(
  seriesTasks.length === 3 && seriesTasks[0] === "open chrome" && seriesTasks[1] === "go to youtube" && seriesTasks[2] === "search lofi",
  "task series splits into ordered, clean parts"
);
assert(gl.tasksLinked("open chrome", "go to youtube"), "follow-up on the opened app is linked to the previous part");
assert(gl.tasksLinked("open youtube", "search for lofi"), "follow-up action in the same page is linked");
assert(!gl.tasksLinked("open notepad", "open calculator"), "independent tasks are not linked");
const seriesSession = {
  goal: seriesGoal,
  kind: "computer" as const,
  history: [] as { tool: string; args: Record<string, unknown>; ok: boolean; note: string; seen: boolean }[],
  pending: null,
  cancelled: false,
  series: gl.initGoalSeries(seriesGoal),
};
assert(!!seriesSession.series && seriesSession.series.tasks.length === 3, "series session initialized for compound goal");
let seriesStage = 0;
const seriesSeen: { index: number; linked: boolean; completed: number; history: number }[] = [];
const seriesActions: string[] = [];
const seriesOut = await gl.runGoal(seriesSession, {
  observe: async () => {
    const screens = [
      { activeWindow: "Desktop", text: "Desktop", elements: [] },
      { activeWindow: "Chrome", text: "Chrome New Tab", elements: [] },
      { activeWindow: "Chrome", text: "YouTube home", elements: [] },
      { activeWindow: "Chrome", text: "YouTube lofi results", elements: [] },
    ];
    return screens[Math.min(seriesStage, screens.length - 1)];
  },
  act: async (a) => {
    seriesActions.push(a.tool);
    seriesStage++;
    return { ok: true, summary: `did ${a.tool}` };
  },
  decide: async (ctx) => {
    if (!ctx.task) return { type: "fail" as const, reason: "missing task context" };
    if (seriesSeen[seriesSeen.length - 1]?.index !== ctx.task.index) {
      seriesSeen.push({
        index: ctx.task.index,
        linked: ctx.task.linkedToPrevious,
        completed: ctx.task.completed.length,
        history: ctx.history.length,
      });
    }
    if (ctx.task.index === 0) {
      if (!ctx.history.some((s) => s.tool === "app.open")) {
        return { type: "act" as const, action: { tool: "app.open", args: { name: "chrome" } } };
      }
      return { type: "done" as const, summary: "Chrome is open", evidence: "Chrome New Tab" };
    }
    if (ctx.task.index === 1) {
      if (!ctx.history.some((s) => s.tool === "browser.navigate")) {
        return { type: "act" as const, action: { tool: "browser.navigate", args: { url: "https://www.youtube.com", browser: "chrome" } } };
      }
      return { type: "done" as const, summary: "YouTube is open", evidence: "YouTube home" };
    }
    if (!ctx.history.some((s) => s.tool === "keyboard.type")) {
      return { type: "act" as const, action: { tool: "keyboard.type", args: { text: "lofi" } } };
    }
    return { type: "done" as const, summary: "Searched lofi on YouTube", evidence: "YouTube lofi results" };
  },
});
assert(seriesOut.status === "done" && seriesOut.summary.includes("Completed all 3 parts"), "all parts complete and report done");
assert(
  seriesSeen.map((s) => s.index).join(",") === "0,1,2" && seriesSeen.map((s) => s.completed).join(",") === "0,1,2",
  "each part is verified done before the next part begins"
);
assert(
  seriesSeen[1].linked && seriesSeen[2].linked && seriesSeen[1].history === 0 && seriesSeen[2].history === 0,
  "linked next parts continue on the current screen and start with fresh step history"
);
assert(seriesSession.series?.current === 3 && seriesSession.series?.completed.length === 3, "series progress stored on the session");
gl.rememberGoalState(seriesSession, "done");
const savedSeries = gl.recallGoalState();
assert(savedSeries?.series?.tasks.length === 3 && savedSeries.series.current === 3, "remembered task keeps series progress");

/* previous chat's remembered task never leaks into a fresh unrelated request */
const waQuestion = {
  question: "Which chat/contact should I select to share the image on WhatsApp?",
  options: ["Amma", "Other chat"],
};
assert(gl.isTaskAnswer("Amma", waQuestion), "option name answers pending question");
assert(gl.isTaskAnswer("option b", waQuestion), "option letter answers pending question");
assert(gl.isTaskAnswer("Sarve the downloaded image to Arma", waQuestion), "STT typo of an option still answers pending question");
assert(!gl.isTaskAnswer("open chrome", waQuestion), "fresh command is not an answer");
assert(
  !gl.isTaskAnswer(
    "Open ChatGPT and prompt it to create natural realization tempo image and download the image and share it to among the downloads.",
    waQuestion
  ),
  "new full task is not an answer"
);
gl.rememberGoalState(
  {
    goal: "share the downloaded image on WhatsApp",
    kind: "computer",
    history: [],
    pending: null,
    asked: waQuestion,
    cancelled: false,
  },
  "needs-input"
);
assert(
  gl.relevantGoalStateContext(
    "Open ChatGPT and prompt it to create natural realization tempo image and download the image and share it to among the downloads."
  ) === "",
  "fresh unrelated request gets no previous task context"
);
assert(gl.relevantGoalStateContext("Shar the image to Amma").includes("WhatsApp"), "answer gets previous task context");
assert(gl.relevantGoalStateContext("Sarve the downloaded image to Arma").includes("Amma"), "typo answer gets previous task context");
assert(gl.relevantGoalStateContext("continue").includes("WhatsApp"), "continue gets previous task context");
gl.clearGoalState();
assert(gl.recallGoalState() === null && gl.relevantGoalStateContext("continue") === "", "clearGoalState drops previous task memory");

/* re-asking the same answered question is retried once with the answer, then stopped */
let repeatAskCalls = 0;
let repeatAskChoice = "";
const repeatAskSession = {
  goal: "share the image",
  kind: "computer" as const,
  history: [],
  pending: null,
  asked: waQuestion,
  cancelled: false,
};
const repeatAskOut = await gl.runGoal(
  repeatAskSession,
  {
    observe: async () => ({ activeWindow: "WhatsApp", text: "WhatsApp", elements: [] }),
    act: async () => ({ ok: true }),
    decide: async (ctx) => {
      repeatAskCalls++;
      if (repeatAskCalls === 2) repeatAskChoice = ctx.choice ?? "";
      return {
        type: "ask" as const,
        question: "Which contact or chat should I select on WhatsApp to share the downloaded temple image?",
        options: ["Amma", "Other chat"],
      };
    },
  },
  { answer: "Shar the image to Amma" }
);
assert(
  repeatAskOut.status === "failed" && repeatAskCalls === 2 && repeatAskChoice.includes("already asked"),
  "re-asking an answered question is retried once with the answer then stopped instead of looping"
);

assert(gl.isContinuationText("continue"), "continue is a continuation");
assert(gl.isContinuationText("now click the first result"), "next-step phrasing is a continuation");
assert(!gl.isContinuationText("open chrome and go to example.com"), "fresh compound command is not a continuation");
gl.rememberGoalState(
  {
    goal: "open chrome and go to youtube",
    kind: "computer",
    history: [{ tool: "app.open", args: { name: "chrome" }, ok: true, note: "opened", seen: true }],
    pending: null,
    cancelled: false,
  },
  "done"
);
const taskCtx = gl.goalStateContext();
assert(taskCtx.includes("open chrome and go to youtube") && taskCtx.includes("app.open"), "previous task context exposes goal and steps");

let painted: { title: string; ref?: string; strokes: unknown[] } | null = null;
const drawOut = await gl.drawGoal("a house", {} as never, {
  findReference: async () => ({ url: "https://example.test/house.jpg", thumb: "", title: "House drawing" }),
  strokes: async () => gl.fallbackStrokes("house"),
  paint: async (p) => {
    painted = p;
    return { ok: true, drawn: p.strokes.length, imageDataUrl: "data:image/jpeg;base64,AA" };
  },
});
assert(drawOut.ok && painted && painted.ref === "https://example.test/house.jpg", "drawing uses researched reference");
assert(painted && Array.isArray(painted.strokes) && painted.strokes.length >= 8, "drawing paints real strokes");

/* ---- calendar sub-tabs route to the scheduler, never to app.open ---- */
const monthlyCal = ui.parseUiPhrase("open the monthly calendar");
assert(monthlyCal?.target === "calendar" && monthlyCal.view === "month", "monthly calendar phrase opens month view");
assert(ui.parseUiPhrase("show my reminders")?.view === "reminders", "reminders phrase opens reminders list");
assert(ui.parseUiPhrase("open my schedules list")?.view === "schedules", "schedules list phrase opens schedules list");
assert(ui.parseUiPhrase("switch to day view")?.view === "day", "day view phrase opens day view");
assert(ui.parseUiCommand({ action: "show", target: "monthly calendar" })?.view === "month", "structured monthly calendar command carries view");
assert(apps.parseAppPhrase("open the monthly calendar") === null, "monthly calendar is not treated as a desktop app");
assert(apps.parseAppPhrase("show my reminders") === null, "reminders list is not treated as a desktop app");

/* ---- brand images: official website first ---- */
const brandPhrase = ui.parseImagePhrase("bring it from their website");
assert(brandPhrase?.fromWebsite === true, "follow-up website phrase flagged as from-website");
assert(ui.parseImagePhrase("show images from Acme's official website")?.query === "Acme", "official website phrase extracts brand");
const sitePick = rs.pickOfficialSite("Acme company", [
  mkSrc("Acme - Wikipedia", "https://en.wikipedia.org/wiki/Acme_Corporation"),
  mkSrc("Acme on Instagram", "https://www.instagram.com/acmecorp"),
  mkSrc("Acme | Home", "https://www.acme.com/"),
]);
assert(sitePick === "https://www.acme.com/", "official site picker prefers the brand's own domain");

/* ---- travel reminders link to the map ---- */
const directPlace = sc.taskPlace({ title: "Meet at office", description: "Location: Marina Beach (13.0500, 80.2824)" });
assert(directPlace?.latitude === 13.05 && directPlace.longitude === 80.2824 && directPlace.name === "Marina Beach", "taskPlace reads stored coordinates");
const travelPlace = sc.taskPlace({ title: "Remind me to travel to Coimbatore", description: "" });
assert(travelPlace?.query === "Coimbatore", "travel reminder derives a map place query from the title");
assert(sc.taskPlace({ title: "Call mom", description: "" }) === null, "non-travel reminder has no map link");
assert(sc.travelPlaceName("Leave for Coimbatore at 5 pm") === "Coimbatore", "travelPlaceName reads leave-for phrasing");
assert(sc.travelPlaceName("Remind me to go to Coimbatore for a meeting") === "Coimbatore", "travelPlaceName strips purpose clause");
const metaPlace = sc.taskPlace({
  title: "Reminder",
  description: "",
  metadata: { place: { name: "Coimbatore", latitude: 11.0168, longitude: 76.9558 } },
});
assert(metaPlace?.name === "Coimbatore" && metaPlace.latitude === 11.0168, "taskPlace reads enriched metadata place");
const travelTask = sc.createTask({
  title: "Travel to Coimbatore",
  trigger: { kind: "once", inMinutes: 120 },
  metadata: {
    place: { name: "Coimbatore", query: "Coimbatore", latitude: 11.0168, longitude: 76.9558 },
    travel: { origin: { latitude: 13.0827, longitude: 80.2707 }, distanceMeters: 32000, durationSeconds: 2880, bufferMin: 10 },
  },
}).task;
assert(sc.travelSummary(travelTask) === "32 km · 48 min", `travelSummary formats distance and ETA (${sc.travelSummary(travelTask)})`);
assert(
  sc.leaveByFor(travelTask) === travelTask.nextRunAt! - (2880 + 600) * 1000,
  "leaveByFor subtracts drive time + buffer from the reminder time"
);
assert(sc.notificationMessage(travelTask) === undefined, "travel reminder toast relies on its map card, not raw coords");
const leadTask = { ...travelTask, metadata: { ...travelTask.metadata, role: "lead" } };
assert(
  (sc.notificationMessage(leadTask) ?? "") === "Time to leave · 32 km · 48 min",
  "leave heads-up speaks the route summary"
);
assert(sc.travelPlaceName("Call mom") === null, "non-travel title yields no place");
sc.cancelTask(travelTask.id);

/* ---- direct locate parsing: no research detour, no false positives ---- */
const eng = await import("../src/engine");
assert(eng.parseLocatePhrase("locate Eiffel Tower") === "Eiffel Tower", "locate X parses");
assert(eng.parseLocatePhrase("where is Coimbatore?") === "Coimbatore", "where is X parses");
assert(eng.parseLocatePhrase("show Marine Beach on the map") === "Marine Beach", "show X on the map parses");
assert(eng.parseLocatePhrase("I'm in Chennai") === "Chennai", "I'm in X parses");
assert(eng.parseLocatePhrase("remind me to travel to Coimbatore at 5") === null, "reminder text is not a locate command");
assert(eng.parseRoutePhrase("directions to Coimbatore") === "Coimbatore", "directions route parses");
assert(eng.parseRoutePhrase("take me from here to the Eiffel Tower") === "Eiffel Tower", "from-here route parses");
assert(eng.parseRoutePhrase("direct me from here to Chennai") === "Chennai", "direct-me route parses");
assert(eng.parseRoutePhrase("navigate to Chennai") === "Chennai", "navigate-to route parses");
assert(eng.parseRoutePhrase("where is Chennai") === null, "plain locate is not a route command");
assert(
  eng.parseRoutePhrase("Find me the west route from my location to Sivan Malay.") === "Sivan Malay",
  "request scaffold + 'from my location' parses destination"
);
assert(
  eng.parseRoutePhrase("Wanted you to find me the best direction from Tamil Nor to Tirupur Kangai M. Seven Malay to my location.") ===
    "Tirupur Kangai M. Seven Malay",
  "mangled spoken direction request parses destination"
);
assert(
  eng.parseRoutePhrase("find me the best route from my location to Sivanmalai") === "Sivanmalai",
  "best route from my location parses"
);
assert(
  JSON.stringify(eng.parseRouteRequest("Can you direct me to Sivan Malai in Piropur?")) ===
    JSON.stringify({ from: "here", to: "Sivan Malai in Piropur" }),
  "direct me to X parses with live origin"
);
assert(
  JSON.stringify(eng.parseRouteRequest("From here, how can I beach to Sivan Malai Song Thirport?")) ===
    JSON.stringify({ from: "here", to: "Sivan Malai Song Thirport" }),
  "from here how can I reach X parses with live origin"
);
assert(
  JSON.stringify(eng.parseRouteRequest("from Chennai to Sivanmalai")) === JSON.stringify({ from: "Chennai", to: "Sivanmalai" }),
  "explicit origin and destination are both kept"
);
assert(eng.parseRouteRequest("Can you direct me to what location?") === null, "generic what location is not a route destination");
assert(eng.isSelfLocateRequest("Can you direct me to what location?"), "direct me to what location asks for self position");
assert(eng.parseRouteRequest("Can you direct me to see?") === null, "bare verb is not a destination");
assert(
  eng.parseRouteRequest("Can you direct me to seven malai iropos?")?.to === "seven malai iropos",
  "mangled place phrase still reaches route resolution"
);
assert(!eng.isSelfLocateRequest("Find me the west route from my location to Sivan Malay."), "route request is not self-locate");
assert(
  !eng.isSelfLocateRequest("Wanted you to find me the best direction from Tamil Nor to Tirupur Kangai M. Seven Malay to my location."),
  "mangled direction request is not self-locate"
);
assert(eng.isSelfLocateRequest("show me on the map") && eng.isSelfLocateRequest("my location"), "self-locate still detected");
assert(
  eng.isSelfLocateRequest("where am I?") &&
    eng.isSelfLocateRequest("locate me in one map") &&
    eng.isSelfLocateRequest("show me on the map") &&
    eng.isSelfLocateRequest("my location"),
  "self-location intent detected"
);
assert(!eng.isSelfLocateRequest("locate Eiffel Tower"), "named place is not self location");
assert(eng.parseLocatePhrase("locate me in one map") === null, "self locate is never geocoded as a place");
assert(eng.parseLocatePhrase("Call mom") === null, "plain chat is not a locate command");
assert(eng.detectIntent("do you remember my name") === "whoami", "remember my name routes to identity answer");
assert(eng.detectIntent("what's my name?") === "whoami", "what's my name routes to identity answer");
assert(eng.detectIntent("do you remember my friend's company") === "recall", "do you remember X routes to recall");
assert(eng.detectIntent("remember my friend's company is Zoho") === "remember", "remember statement still saves");
assert(eng.detectIntent("remember that I like jazz") === "remember", "explicit remember still saves");
const dayReply = eng.chatReply("How is your day going?", "en", { assistant: "rooki", master: "mirun" });
assert(dayReply.length > 8 && /[?.!]$/.test(dayReply), `day small talk has a natural reply (${dayReply})`);

/* ---- map directions helpers: geocode fallback normalization + origin choice ---- */
const loc = await import("../src/location");
const photon = loc.photonToResult({
  properties: { name: "Eiffel Tower", city: "Paris", state: "Ile-de-France", country: "France", street: "" },
  geometry: { coordinates: [2.2945, 48.8584] },
});
assert(
  photon.name.includes("Eiffel Tower") && photon.city === "Paris" && photon.latitude === 48.8584 && photon.longitude === 2.2945,
  "photon geocode result normalizes to place shape"
);
assert(loc.pickRouteOrigin({ live: null, saved: null, map: null }) === null, "no origin when nothing is known");
assert(
  loc.pickRouteOrigin({ live: { latitude: 1, longitude: 2 }, saved: { latitude: 3, longitude: 4 }, map: null })?.latitude === 1,
  "live origin wins"
);
assert(
  loc.pickRouteOrigin({ live: null, saved: { latitude: 3, longitude: 4 }, map: { latitude: 5, longitude: 6 } })?.latitude === 3,
  "saved origin preferred over map origin"
);
assert(loc.pickRouteOrigin({ map: { latitude: 5, longitude: 6 } })?.longitude === 6, "map origin is the last fallback");

/* ---- map routing profiles and distance math ---- */
assert(li.routeProfiles("walking")[0] === "foot" && li.routeProfiles("cycling")[0] === "bike", "route profiles map travel modes");
assert(
  li.formatRouteStep({ name: "Tiruppur Road", distance: 450, maneuver: { type: "turn", modifier: "right" } }) ===
    "Turn right onto Tiruppur Road (450 m)",
  "route step reads like a navigation cue"
);
const meters = li.haversineMeters({ latitude: 13.0827, longitude: 80.2707 }, { latitude: 13.0827, longitude: 80.2807 });
assert(meters > 1000 && meters < 1200, `haversine sanity (${meters})`);

/* ---- boot progress is bounded to 100 and settles honestly ---- */
const bs = await import("../src/BootScreen");
const bootChecks: import("../src/BootScreen").Check[] = [
  { id: "ui", label: "UI", weight: 6, state: "ok" },
  { id: "stt", label: "STT", weight: 88, state: "running" },
  { id: "tts", label: "TTS", weight: 6, state: "ok" },
];
const bootMid = bs.bootTarget(bootChecks, "loading_weights");
assert(bootMid > 12 && bootMid < 100, `boot mid-progress in range (${bootMid})`);
const bootAllOk = bs.bootTarget(
  bootChecks.map((c) => ({ ...c, state: c.state === "running" ? "ok" : c.state })),
  "ready"
);
assert(bootAllOk === 100, "boot settles at exactly 100");
assert(bs.bootTarget([{ id: "u", label: "U", weight: 500, state: "ok" }], "ready") <= 100, "boot never exceeds 100");
assert(
  bs.bootTarget(bootChecks.map((c) => ({ ...c, state: c.state === "running" ? "degraded" : c.state })), "loading_weights") === 100,
  "degraded boot still completes at 100"
);

/* ---- diagram tool: subject parsing, catalog presence, chart palette, image relevance ---- */
assert(tl.diagramSubject("draw a diagram of the water cycle") === "water cycle diagram", "diagram subject normalized");
assert(tl.diagramSubject("can you sketch a diagram of the solar system") === "solar system diagram", "conversational diagram subject");
assert(tl.CATALOG.includes("diagram.build"), "diagram.build is in the AI tool catalog");
assert(tl.normalizeChartColors("#7C5CFF, 35e0ff #bad")[0] === "#7c5cff", "chart palette normalizes hex");
assert(tl.normalizeChartColors("not-a-color").length === 0, "chart palette drops junk");
assert(rs.imageIsRelevant("water cycle diagram", { title: "Water cycle diagram.svg" }), "relevant diagram accepted");
assert(!rs.imageIsRelevant("water cycle diagram", { title: "Logo of some company" }), "unrelated logo rejected");
assert(!rs.imageIsRelevant("water cycle diagram", { title: "Diagram of a plant cell" }), "generic word alone is not relevant");
assert(rs.imageIsRelevant("water cycle diagram", { title: "Photo", pageTitle: "The Water Cycle for Kids" }), "page title counts for relevance");
assert(!vc.isMicLive() && !vc.isRecording(), "voice state starts honestly not listening");

/* ---- draggable popup clamp keeps the card inside its host ---- */
const dr = await import("../src/draggable");
const bnd = { left: 0, top: 0, right: 800, bottom: 600 };
const clamped = dr.clampTranslate({ left: 100, top: 100, width: 200, height: 100 }, 1000, -500, bnd);
assert(clamped.x === 500 && clamped.y === -100, `drag clamps to bounds (${clamped.x},${clamped.y})`);
const free = dr.clampTranslate({ left: 100, top: 100, width: 200, height: 100 }, 20, 30, bnd);
assert(free.x === 20 && free.y === 30, "drag inside bounds moves freely");

/* ---- follow-up watch notifies once on terminal state ---- */
const w0 = { title: "report", status: "scheduled" as const, lastRunAt: undefined };
const f1 = sc.followTaskTick(w0, { title: "report", status: "scheduled", lastRunAt: undefined });
assert(f1.notice === null && f1.watch !== null, "unchanged followed task stays quiet");
const f2 = sc.followTaskTick(f1.watch, { title: "report", status: "completed", lastRunAt: 123 });
assert(f2.notice?.kind === "completed" && f2.notice.done && f2.watch === null, "completed task notifies and stops watching");
assert(sc.followTaskTick(w0, undefined).watch === null, "deleted task stops watching");

/* ---- music queue phrases: named tracks queue without replacing current song ---- */
const q1 = eng.parseQueuePhrase("add coldplay yellow to the queue");
assert(q1 === "coldplay yellow", `queue phrase extracts track (${q1})`);
const q2 = eng.parseQueuePhrase("play arijit singh next");
assert(q2 === "arijit singh", `play X next extracts track (${q2})`);
const q3 = eng.parseQueuePhrase("queue up shape of you");
assert(q3 === "shape of you", `queue up extracts track (${q3})`);
assert(eng.parseQueuePhrase("add the next song to the queue") === null, "bare next song leaves resolution to the AI");
assert(eng.parseQueuePhrase("show the map") === null, "plain task is not a queue command");
assert(!!tl.toolByName("music.queue"), "music.queue tool is registered");
const q4 = eng.parseQueuePhrase("play kesariya after this song");
assert(q4 === "kesariya", `queue after this extracts track (${q4})`);
const q5 = eng.parseQueuePhrase("把 kesariya 加入队列");
assert(q5 === "kesariya", `Chinese queue phrase extracts track (${q5})`);
assert(eng.parseQueuePhrase("next song by arijit") === null, "ambiguous next song by X stays with the AI");
const c1 = eng.parseChangeSongPhrase("change the song to shape of you");
assert(c1 === "shape of you", `change song extracts replacement track (${c1})`);
const c2 = eng.parseChangeSongPhrase("play yellow instead");
assert(c2 === "yellow", `play X instead extracts track (${c2})`);
const c3 = eng.parseChangeSongPhrase("换一首 yellow");
assert(c3 === "yellow", `Chinese change song extracts track (${c3})`);
assert(eng.parseChangeSongPhrase("next") === null && eng.parseChangeSongPhrase("next song by arijit") === null, "bare transport is not a change-song command");

/* ---- explicit play/change-song requests run deterministically (no "Ready?" stall) ---- */
const pm1 = eng.parsePlayMediaPhrase("Play Radi Moor Song «Tamil Melody».");
assert(pm1?.query === "Radi Moor Song Tamil Melody" && pm1.kind === "music", `play phrase extracts quoted track (${JSON.stringify(pm1)})`);
const pm2 = eng.parsePlayMediaPhrase("Please play some Tamil melody songs for sleep");
assert(pm2?.query === "Tamil melody songs for sleep" && pm2.kind === "music", `play phrase strips filler (${JSON.stringify(pm2)})`);
const pm3 = eng.parsePlayMediaPhrase("Now change the song to Pradeep Kumar Melody song");
assert(pm3?.query === "Pradeep Kumar Melody song" && pm3.kind === "music", `change-song phrase strips leading now (${JSON.stringify(pm3)})`);
const pm4 = eng.parsePlayMediaPhrase("play the song Good Night");
assert(pm4?.query === "Good Night" && pm4.kind === "music", `play the song X extracts title (${JSON.stringify(pm4)})`);
assert(eng.parsePlayMediaPhrase("play yellow instead")?.query === "yellow", "play X instead extracts track");
assert(eng.parsePlayMediaPhrase("play a tutorial video about cats")?.kind === "video", "video phrase routes to video.play");
assert(eng.parsePlayMediaPhrase("play music") === null, "bare play music stays with the AI");
assert(eng.parsePlayMediaPhrase("play a song") === null, "bare play a song stays with the AI");
assert(eng.parsePlayMediaPhrase("play trivia") === null && eng.parsePlayMediaPhrase("play a game with me") === null, "games never route to music");
assert(eng.parsePlayMediaPhrase("play yellow next") === null, "queue phrases stay with queue parser");
const toneSleep = pl.readTone("Good night, Roki. I am feeling asleep.");
assert(toneSleep.label === "tender-sleepy" && toneSleep.temperature === "warm" && toneSleep.energy === "low", "sleepy goodnight reads warm/low");
const toneAngry = pl.readTone("I am so frustrated and angry right now");
assert(toneAngry.label === "heated" && toneAngry.temperature === "hot", "anger reads hot/high");
assert(pl.readTone("what time is it")?.label === "neutral", "plain command reads neutral");

/* ---- ROOKI character: time vibe, arc, situation, backtalk, boot AI states ---- */
const ps = await import("../src/persona");
ps.resetCharacterForTests();
assert(ps.timeVibe(new Date(2027, 0, 1, 3, 0)).part === "late-night", "3 AM reads late-night");
assert(
  ps.timeVibe(new Date(2027, 0, 1, 9, 0)).part === "morning" &&
    ps.timeVibe(new Date(2027, 0, 1, 14, 0)).part === "afternoon" &&
    ps.timeVibe(new Date(2027, 0, 1, 19, 0)).part === "evening" &&
    ps.timeVibe(new Date(2027, 0, 1, 23, 0)).part === "night",
  "time vibe covers the whole clock"
);
const softTurn = ps.noteCharacterTurn("I feel really sad and lonely tonight", new Date(2027, 0, 1, 23, 0));
assert(
  softTurn.softness > 0.4 && /soft/i.test(ps.characterArc(softTurn, new Date(2027, 0, 1, 23, 0))),
  "heavy moment makes arc soft"
);
ps.resetCharacterForTests();
const roughTurn = ps.noteCharacterTurn("shut up, you're useless", new Date(2027, 0, 1, 18, 0));
assert(
  roughTurn.annoyance > 0.25 && /annoyed/i.test(ps.characterArc(roughTurn, new Date(2027, 0, 1, 18, 0))),
  "insult raises annoyance and arc sharpens"
);
const warmTurn = ps.noteCharacterTurn("thank you, you're the best", new Date(2027, 0, 1, 18, 5));
assert(warmTurn.annoyance < roughTurn.annoyance, "warmth cools annoyance down");
const backTalk = pl.readTone("shut up you stupid thing");
assert(backTalk.label === "backtalk" && pl.toneToEmotion(backTalk.label) === "angry", "rudeness reads backtalk -> angry");
assert(pl.toneToEmotion("tender-sleepy") === "tired" && pl.toneToEmotion("tense") === "stressed", "tones map onto TTS emotion states");
ps.setSituation({
  panels: ["media player", "research"],
  activeTab: "research",
  media: { title: "Test Song", playing: true, kind: "music" },
  research: "climate",
});
const sit = ps.situationLine();
assert(
  sit.includes("media player") && sit.includes('playing "Test Song"') && sit.includes("climate"),
  "situation line carries panels, media and research"
);
const cp = ps.characterPrompt("ROOKI", "Master", new Date(2027, 0, 1, 23, 0));
assert(
  cp.includes("Time right now") && cp.includes("emotional state & arc") && cp.includes("media player"),
  "character prompt carries time, arc and app situation"
);
assert(
  cp.includes("THIS moment (conversation)") && cp.includes("2-4 natural sentences") && cp.includes("Commands/tool actions 1 short line"),
  "conversation section carries its own length/tone rules"
);
assert(
  cp.includes("Expression in dialogue") && /exclamation marks/i.test(cp) && /question marks/i.test(cp),
  "character prompt asks for expressive punctuation in dialogue"
);
const greetingCp = ps.characterPrompt("ROOKI", "Master", new Date(2027, 0, 1, 23, 0), "greeting");
assert(
  greetingCp.includes("THIS moment (greeting)") && greetingCp.includes("waking-up boot greeting") && greetingCp.includes("Live system states are factual"),
  "greeting section carries its own length/tone rules"
);
ps.setSituation({ panels: [] });
ps.resetCharacterForTests();

/* ---- AI-adjustable layout: per-panel size variants + arrangement ---- */
assert(ui.normalizeUiSize("wide") === "wide" && ui.normalizeUiSize("maximized") === "full" && ui.normalizeUiSize("slim") === "compact", "size aliases normalize");
const sizedCmd = ui.parseUiCommand({ action: "show", target: "calendar", size: "wide" });
assert(sizedCmd?.target === "calendar" && sizedCmd.action === "show" && sizedCmd.size === "wide", "structured size rides along with show");
const resizeCmd = ui.parseUiCommand({ target: "map", size: "compact" });
assert(resizeCmd?.action === "resize" && resizeCmd.size === "compact", "bare size arg resizes target");
assert(ui.parseSizePhrase("make the calendar wide")?.size === "wide" && ui.parseSizePhrase("make the calendar wide")?.target === "calendar", "size phrase targets calendar");
assert(ui.parseSizePhrase("resize the song panel to full")?.target === "media" && ui.parseSizePhrase("resize the song panel to full")?.size === "full", "song maps to media and full size");
assert(ui.parseUiPhrase("show the map compact")?.size === "compact" && ui.parseUiPhrase("show the map compact")?.action === "show", "show phrase carries trailing size");
assert(ui.parseUiPhrase("show research on climate change") === null, "size parsing does not hijack research topic");
assert(ui.layoutPanelOf("sched") === "calendar" && ui.sizeForPanel({ calendar: "wide" }, "calendar") === "wide" && ui.sizeForPanel({}, "map") === "medium", "layout size lookup with medium default");
ui.saveLayoutSizes({ calendar: "wide", map: "compact", bogus: "full" as never });
const loadedLayout = ui.loadLayoutSizes();
assert(loadedLayout.calendar === "wide" && loadedLayout.map === "compact" && !("bogus" in loadedLayout), "layout sizes persist per tab and drop junk");
ui.saveLayoutSizes({});

/* ---- spoken boot announcement (personality + live data, no invented info) ---- */
const bg = await import("../src/bootGreeting");
const bootModules = [
  { label: "Interface", state: "ok" },
  { label: "STT — TinyASR", state: "ok" },
  { label: "Voice Out", state: "ok" },
];
const morningBrief = bg.buildBootAnnouncement({
  now: new Date(2027, 0, 1, 9, 15),
  modules: bootModules,
  location: { city: "Coimbatore", region: "Tamil Nadu", country: "India" },
  weather: { temp: 28, condition: "Sunny", rain: 10 },
  variant: 0,
});
assert(morningBrief.startsWith("Good morning, Master."), "morning greeting addresses Master");
assert(
  morningBrief.includes("Interface") && /TinyASR/.test(morningBrief) && /Voice Out/i.test(morningBrief),
  "boot brief names actual loaded modules dynamically"
);
assert(/three/i.test(morningBrief) && /(up and running|online)/.test(morningBrief), "boot brief confirms all systems active");
assert(morningBrief.includes("Coimbatore, Tamil Nadu") && morningBrief.includes("28 degrees") && morningBrief.includes("sunny"), "boot brief includes live city/region and weather");
assert(!/rain/i.test(morningBrief), "rain chance omitted when it is not relevant");
assert(/9:15\s?AM/.test(morningBrief), "boot brief uses 12-hour local time");
for (const robotic of ["System status:", "Current location:", "Weather report:", "The time is"]) {
  assert(!morningBrief.includes(robotic), `boot brief avoids robotic label: ${robotic}`);
}
const rainyBrief = bg.buildBootAnnouncement({
  now: new Date(2027, 0, 1, 15, 52),
  modules: bootModules,
  location: { city: "Coimbatore", region: "Tamil Nadu" },
  weather: { temp: 30, condition: "Partly cloudy", rain: 70 },
  variant: 1,
});
assert(rainyBrief.startsWith("Good afternoon, Master."), "afternoon greeting");
assert(/rain/i.test(rainyBrief) && /70/.test(rainyBrief), "rain chance mentioned when relevant");
const eveningBrief = bg.buildBootAnnouncement({
  now: new Date(2027, 0, 1, 19, 10),
  modules: bootModules,
  variant: 0,
});
assert(eveningBrief.startsWith("Good evening, Master."), "evening greeting");
assert(!/degrees|Coimbatore|Tamil Nadu/.test(eveningBrief), "location and weather skipped when unavailable");
const nightBrief = bg.buildBootAnnouncement({
  now: new Date(2027, 0, 1, 23, 30),
  modules: bootModules,
  variant: 0,
});
assert(nightBrief.startsWith("Hey, Master.") && !/good night/i.test(nightBrief), "night greeting is Hey, Master");
const degradedBrief = bg.buildBootAnnouncement({
  now: new Date(2027, 0, 1, 10, 0),
  modules: [
    { label: "Interface", state: "ok" },
    { label: "STT — TinyASR", state: "degraded" },
    { label: "Voice Out", state: "ok" },
  ],
  variant: 0,
});
assert(/TinyASR/.test(degradedBrief) && /warming up/i.test(degradedBrief), "degraded module reported as actual issue");
assert(!/all three|three systems are up|online and ready/i.test(degradedBrief), "degraded module is not claimed active");
const v0 = bg.buildBootAnnouncement({ now: new Date(2027, 0, 1, 9, 0), modules: bootModules, variant: 0 });
const v1 = bg.buildBootAnnouncement({ now: new Date(2027, 0, 1, 9, 0), modules: bootModules, variant: 1 });
const v2 = bg.buildBootAnnouncement({ now: new Date(2027, 0, 1, 9, 0), modules: bootModules, variant: 2 });
const v3 = bg.buildBootAnnouncement({ now: new Date(2027, 0, 1, 9, 0), modules: bootModules, variant: 3 });
assert(new Set([v0, v1, v2, v3]).size === 4 && bg.BOOT_VARIANT_COUNT === 4, "greeting varies between launches");
assert(bg.spokenModuleName("STT — TINYASR") === "STT TinyASR", "module labels spoken naturally");
assert(bg.parseBootReport('[{"label":"Interface","state":"ok"}]')?.[0].label === "Interface", "boot report query parses");
assert(bg.parseBootReport("not json") === null, "junk boot report ignored");
const bootPrompt = bg.buildBootAiPrompt(
  {
    now: new Date(2027, 0, 1, 1, 1),
    master: "Master",
    modules: [
      { label: "Interface", state: "ok" },
      { label: "STT — TinyASR", state: "degraded" },
      { label: "Voice Out", state: "ok" },
    ],
    location: { city: "Tiruppur", region: "Tamil Nadu" },
    weather: { temp: 22, condition: "Smoky haze", rain: 10 },
  },
  "ROOKI"
);
assert(
  bootPrompt.user.includes("STT TinyASR is degraded") && bootPrompt.user.includes("Interface") && bootPrompt.user.includes("1:01 AM"),
  "boot AI prompt includes live module states and time"
);
assert(
  /Tiruppur, Tamil Nadu/.test(bootPrompt.user) && /22 degrees/.test(bootPrompt.user) && /Smoky haze/.test(bootPrompt.user),
  "boot AI prompt includes location and weather"
);
assert(
  /You decide the vibe/i.test(bootPrompt.system) && /never say all are fine/i.test(bootPrompt.system),
  "boot AI prompt lets AI decide the vibe and forbids false all-good claims"
);
assert(
  /Always open with a real spoken greeting that matches this exact time of day/i.test(bootPrompt.system) &&
    /must always be there/i.test(bootPrompt.system) &&
    /no roleplay actions, stage directions/i.test(bootPrompt.system) &&
    /Express feelings with real punctuation/i.test(bootPrompt.system),
  "boot AI prompt requires live greeting/time/weather/states, expression and no stage directions"
);
assert(
  /late night/i.test(bootPrompt.user) && /THIS moment \(greeting\)/i.test(bootPrompt.system),
  "boot AI prompt carries the time-of-day character with greeting section rules"
);
const aiNoStates = bg.ensureBootStates(
  "Hey Master. It's 1 AM and you're awake again - what happened to you? Oh god.",
  { now: new Date(2027, 0, 1, 1, 1), modules: bootModules, variant: 0 }
);
assert(
  aiNoStates.includes("Hey Master.") &&
    /Interface/.test(aiNoStates) &&
    /TinyASR/.test(aiNoStates) &&
    /Voice Out/i.test(aiNoStates) &&
    /three/i.test(aiNoStates) &&
    /(up and running|online)/i.test(aiNoStates),
  "AI greeting gets live module states appended when it skipped them"
);
const aiWithStates = "Evening. It's 7:00 PM. Interface, STT TinyASR and Voice Out are all online, so we're good to go.";
assert(
  bg.ensureBootStates(aiWithStates, { now: new Date(2027, 0, 1, 19, 0), modules: bootModules, variant: 0 }) ===
    aiWithStates,
  "AI greeting that already carries greeting, time and all module states is not padded"
);
const wrongMorning = bg.ensureBootStates(
  'Good morning, my friend... *sips tea slowly* "The smoky haze down there is thick and stubborn tonight, but here? Interface, STT TinyASR, and Voice Out are all online."',
  {
    now: new Date(2027, 0, 1, 23, 30),
    master: "mirun",
    modules: bootModules,
    location: { city: "Tiruppur", region: "Tamil Nadu" },
    weather: { temp: 22, condition: "Smoky haze", rain: 10 },
    variant: 0,
  }
);
assert(/^Hey, my friend/.test(wrongMorning) && !/good morning/i.test(wrongMorning), `wrong time-of-day greeting is corrected (${wrongMorning})`);
assert(/11:30\s?PM/.test(wrongMorning) && (wrongMorning.match(/11:30\s?PM/g) ?? []).length === 1, "AI greeting always carries the real local time once");
assert(/Tiruppur, Tamil Nadu/.test(wrongMorning) && /22 degrees/.test(wrongMorning), "AI greeting keeps/gets the live location and weather");
assert(!/sips|"|\*/.test(wrongMorning), "roleplay actions and quotes are stripped from the spoken greeting");
const missingCore = bg.ensureBootStates("Interface, STT TinyASR and Voice Out are all online!", {
  now: new Date(2027, 0, 1, 9, 15),
  master: "mirun",
  modules: bootModules,
  location: { city: "Coimbatore", region: "Tamil Nadu" },
  weather: { temp: 28, condition: "Sunny", rain: 10 },
  variant: 0,
});
assert(/^Good morning, mirun\./.test(missingCore), `missing greeting gets time-appropriate opener + address (${missingCore})`);
assert(/9:15\s?AM/.test(missingCore) && /Coimbatore, Tamil Nadu/.test(missingCore) && /28 degrees/.test(missingCore), "missing time/weather core is appended");
assert(/Interface/.test(missingCore) && /TinyASR/.test(missingCore) && /Voice Out/i.test(missingCore), "module states stay in the core");
ps.resetCharacterForTests();
ps.noteCharacterTurn("shut up you are stupid and useless", new Date(2027, 0, 1, 9, 0));
const angryGreeting = bg.buildBootAnnouncement({ now: new Date(2027, 0, 1, 9, 0), modules: bootModules, variant: 0 });
assert(
  /(?:grumpy|don't test me|not in the mood|cut the nonsense|push it|make it quick)/i.test(angryGreeting) &&
    angryGreeting.startsWith("Good morning, Master."),
  `annoyed character state yields angry greeting words while keeping greeting/time/states (${angryGreeting})`
);
ps.resetCharacterForTests();
assert(
  pl.speechClean("Hello *sips tea slowly* friend").trim() === "Hello friend",
  "speechClean removes roleplay actions instead of speaking them"
);
const longAi = "Hey Master. It's 1 AM. Go to sleep. You're impossible. I'm still awake. What do you need?";
const cappedGreeting = bg.ensureBootStates(longAi, {
  now: new Date(2027, 0, 1, 1, 0),
  modules: bootModules,
  variant: 0,
});
assert(
  cappedGreeting.split(/(?<=[.!?])\s+/).filter(Boolean).length <= 4 &&
    /Interface/.test(cappedGreeting) &&
    /TinyASR/.test(cappedGreeting),
  "boot greeting stays within 4 sentences and still carries module states"
);
const longGoodAi = "One. Two. Three. Four. Five. Interface, STT TinyASR and Voice Out are all online.";
assert(
  bg.ensureBootStates(longGoodAi, { now: new Date(2027, 0, 1, 9, 0), modules: bootModules, variant: 0 })
    .split(/(?<=[.!?])\s+/)
    .filter(Boolean).length === 4,
  "boot greeting with states is capped at 4 sentences"
);
const aiSilentBad = bg.ensureBootStates(
  "Morning! Interface, STT TinyASR and Voice Out are awake and ready to go.",
  {
    now: new Date(2027, 0, 1, 9, 0),
    modules: [
      { label: "Interface", state: "ok" },
      { label: "STT — TinyASR", state: "degraded" },
      { label: "Voice Out", state: "ok" },
    ],
    variant: 0,
  }
);
assert(
  /warming up/i.test(aiSilentBad) && !/ready to go/i.test(aiSilentBad.split(/\.\s/)[1] ?? ""),
  "AI greeting that omits a degraded state gets the real status appended"
);
const aiFalseAllGood = bg.ensureBootStates(
  "Morning! Interface, STT TinyASR and Voice Out are all online - all systems ready.",
  {
    now: new Date(2027, 0, 1, 9, 0),
    modules: [
      { label: "Interface", state: "ok" },
      { label: "STT — TinyASR", state: "degraded" },
      { label: "Voice Out", state: "ok" },
    ],
    variant: 0,
  }
);
assert(
  /warming up/i.test(aiFalseAllGood) && /degraded|still warming/i.test(aiFalseAllGood),
  "AI greeting claiming all-good over a degraded module gets corrected with real states"
);

/* ---- location service: fresh fix, accuracy, reverse geocode, fallbacks ---- */
loc.resetLocationServiceForTests();
const nowTs = Date.now();
assert(loc.isFreshFix({ latitude: 11.15, longitude: 77.36, accuracy: 150, timestamp: nowTs }), "fresh WiFi fix accepted");
assert(!loc.isFreshFix({ latitude: 11.15, longitude: 77.36, accuracy: 150, timestamp: nowTs - 10 * 60 * 1000 }), "stale fix rejected");
assert(!loc.isFreshFix({ latitude: 11.15, longitude: 77.36, accuracy: 20000, timestamp: nowTs }), "inaccurate fix rejected");
assert(!loc.isFreshFix({ latitude: 0, longitude: 0, accuracy: 10, timestamp: nowTs }), "null island rejected");
assert(loc.mapNativePermission("Allowed") === "granted" && loc.mapNativePermission("Denied") === "denied" && loc.mapNativePermission("Unspecified") === "prompt", "native permission mapping");
assert(loc.nativeErrorKind("timeout") === "timeout" && loc.nativeErrorKind("permission_denied") === "denied" && loc.nativeErrorKind("device_disabled") === "unavailable", "native error classification");
assert(loc.browserErrorKind(1) === "denied" && loc.browserErrorKind(2) === "unavailable" && loc.browserErrorKind(3) === "timeout", "browser error classification");
const nom = loc.nominatimToResult(
  {
    display_name: "Puluvapatti, Tiruppur, Tamil Nadu, 641603, India",
    lat: "11.156",
    lon: "77.3599",
    address: { suburb: "Puluvapatti", state_district: "Tiruppur", state: "Tamil Nadu", postcode: "641603", country: "India" },
  },
  11.156,
  77.3599
);
assert(
  nom.locality === "Puluvapatti" && nom.district === "Tiruppur" && nom.city === "Tiruppur" && nom.postalCode === "641603" && nom.region === "Tamil Nadu" && nom.latitude === 11.156,
  "nominatim reverse includes locality/district/city/postcode and keeps device coords"
);
const primed = loc.primePrefetchedLocation(
  { latitude: 11.1556, longitude: 77.3602, accuracy: 212, timestamp: nowTs, provider: "windows-native", approximate: false, positionSource: "WiFi" },
  { city: "Tiruppur", region: "Tamil Nadu", country: "India", locality: "Puluvapatti" }
);
assert(
  primed.status === "active" && primed.location?.city === "Tiruppur" && primed.location?.locality === "Puluvapatti" && primed.location?.approximate === false,
  "boot prefetch location primes the shared snapshot"
);
const primedApprox = loc.primePrefetchedLocation(
  { latitude: 11.15, longitude: 77.36, accuracy: null, timestamp: nowTs, provider: "ip-approx", approximate: true, positionSource: "IP" },
  null
);
assert(
  primedApprox.location?.approximate === true && primedApprox.location?.source === "ip",
  "approximate prefetch stays clearly labelled"
);
loc.resetLocationServiceForTests();

const realFetch = globalThis.fetch;
const geoStub = async (input: any) => {
  const url = String(input);
  if (url.includes("ipwho.is")) {
    return new Response(
      JSON.stringify({ success: true, latitude: 11.1, longitude: 77.3, city: "Tiruppur", region: "Tamil Nadu", country: "India" }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }
  if (url.includes("nominatim") && url.includes("/reverse")) {
    const u = new URL(url, "https://example.test");
    const lat = Number(u.searchParams.get("lat"));
    const lon = Number(u.searchParams.get("lon"));
    const city = Math.abs(lat - 13.0827) < 0.02 ? "Chennai" : "Tiruppur";
    return new Response(
      JSON.stringify({
        display_name: `${city}, Tamil Nadu, India`,
        lat: String(lat),
        lon: String(lon),
        address: { suburb: "Central", state_district: city, state: "Tamil Nadu", postcode: "641603", country: "India" },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }
  return new Response("{}", { status: 404 });
};
const winAny = (globalThis as unknown as { window: { rookiDesktop?: unknown } }).window;
const savedBridge = winAny.rookiDesktop;
try {
  globalThis.fetch = geoStub as typeof fetch;
  winAny.rookiDesktop = {
    getNativeLocation: async () => ({
      ok: true,
      latitude: 11.155619,
      longitude: 77.360153,
      accuracy: 212,
      timestamp: Date.now(),
      positionSource: "WiFi",
      permission: "Allowed",
    }),
  };
  const snapA = await loc.refreshLocation({ allowApprox: false, force: true });
  assert(
    snapA.status === "active" && snapA.provider === "windows-native" && snapA.positionSource === "WiFi" && snapA.permission === "granted",
    "native Windows fix stored with provider + permission"
  );
  assert(
    snapA.location?.latitude === 11.155619 && snapA.location?.longitude === 77.360153,
    "device coordinates preserved (not replaced by geocoder)"
  );
  assert(
    snapA.location?.accuracy === 212 && snapA.location?.city === "Tiruppur" && snapA.location?.region === "Tamil Nadu" && snapA.location?.postalCode === "641603",
    "reverse geocode populates city/region/accuracy"
  );
  assert(snapA.location?.approximate === false, "native fix is not approximate");

  winAny.rookiDesktop = {
    getNativeLocation: async () => ({
      ok: true,
      latitude: 13.0827,
      longitude: 80.2707,
      accuracy: 80,
      timestamp: Date.now(),
      positionSource: "Satellite",
      permission: "Allowed",
    }),
  };
  const snapB = await loc.refreshLocation({ allowApprox: false, force: true });
  assert(snapB.location?.city === "Chennai" && snapB.location?.latitude === 13.0827, "changed coordinates resolve to the new city");

  loc.resetLocationServiceForTests();
  winAny.rookiDesktop = {
    getNativeLocation: async () => ({ ok: false, error: "permission_denied", permission: "Denied", message: "denied" }),
  };
  globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  const snapDenied = await loc.refreshLocation({ allowApprox: true, force: true });
  assert(
    snapDenied.status === "failed" && snapDenied.errorKind === "denied" && snapDenied.permission === "denied" && snapDenied.location === null,
    "permission denied reported as denied, no invented location"
  );

  winAny.rookiDesktop = { getNativeLocation: async () => ({ ok: false, error: "timeout", permission: "Allowed" }) };
  const snapTimeout = await loc.refreshLocation({ allowApprox: false, force: true });
  assert(snapTimeout.status === "failed" && snapTimeout.errorKind === "timeout", "timeout reported distinctly");

  loc.resetLocationServiceForTests();
  globalThis.fetch = geoStub as typeof fetch;
  winAny.rookiDesktop = { getNativeLocation: async () => ({ ok: false, error: "device_disabled", permission: "Allowed" }) };
  const snapApprox = await loc.refreshLocation({ allowApprox: true, force: true });
  assert(
    snapApprox.status === "active" && snapApprox.location?.approximate === true && snapApprox.location?.source === "ip" && snapApprox.provider === "ip-approx",
    "IP fallback clearly marked approximate"
  );
  assert(snapApprox.location?.latitude === 11.1 && snapApprox.location?.longitude === 77.3, "IP fallback keeps network estimate coords");

  loc.resetLocationServiceForTests();
  localStorage.setItem(
    "rooki.location.v1",
    JSON.stringify({
      name: "Coimbatore, Tamil Nadu, India",
      city: "Coimbatore",
      region: "Tamil Nadu",
      country: "India",
      latitude: 11.0168,
      longitude: 76.9558,
      timezone: "Asia/Kolkata",
      source: "saved",
      updatedAt: Date.now() - 86400000,
    })
  );
  globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  winAny.rookiDesktop = { getNativeLocation: async () => ({ ok: false, error: "permission_denied", permission: "Denied" }) };
  const snapStale = await loc.refreshLocation({ allowApprox: false, force: true });
  assert(snapStale.location === null && snapStale.status === "failed", "saved/stale city is never substituted for a fresh detection");

  const weatherMod = await import("../src/weather");
  weatherMod.clearWeatherCache();
  let weatherUrl = "";
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    weatherUrl = url;
    if (url.includes("wttr.in") || url.startsWith("/wttr/")) {
      return new Response(
        JSON.stringify({
          current_condition: [
            {
              temp_C: "28",
              FeelsLikeC: "31",
              weatherDesc: [{ value: "Sunny" }],
              humidity: "50",
              windspeedKmph: "8",
              winddir16Point: "E",
              pressure: "1010",
              visibility: "10",
              uvIndex: "6",
            },
          ],
          weather: [
            {
              date: "2027-01-01",
              maxtempC: "30",
              mintempC: "22",
              astronomy: [{ sunrise: "6:00 AM", sunset: "6:00 PM" }],
              hourly: [
                { time: "1200", chanceofrain: "65", precipMM: "0", weatherDesc: [{ value: "Sunny" }], uvIndex: "6" },
                { time: "600", chanceofrain: "20", precipMM: "0", weatherDesc: [{ value: "Sunny" }], uvIndex: "1" },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const detected = snapA.location!;
  const wres = await weatherMod.getWeather(detected);
  assert(
    !!wres && wres.current.temperature === 28 && wres.location.latitude === 11.155619 && wres.location.longitude === 77.360153,
    "weather result tied to detected coordinates"
  );
  assert(/11\.1556/.test(decodeURIComponent(weatherUrl)), `weather request uses detected coordinates (${weatherUrl})`);
} finally {
  globalThis.fetch = realFetch;
  if (savedBridge === undefined) delete winAny.rookiDesktop;
  else winAny.rookiDesktop = savedBridge;
  loc.resetLocationServiceForTests();
  localStorage.removeItem("rooki.location.v1");
}

/* ---- typo correction uses command words + memory vocabulary ---- */
const typo = await import("../src/typo");
assert(typo.correctSpelling("what is the wether tommorow") === "what is the weather tomorrow", "common command typos corrected");
assert(typo.correctSpelling("what time is it") === "what time is it", "time is not rewritten as timer");
assert(typo.correctSpelling("weather in new york") === "weather in new york", "known words untouched");
mem.upsertMemory("fact", "Favorite place: Marina Beach (13.0500, 80.2824)", { category: "location", key: "favorite_marina_beach" });
assert(typo.memoryVocabulary().includes("marina") && typo.memoryVocabulary().includes("beach"), "remembered places feed the vocabulary");
assert(typo.correctSpelling("directions to marina bech") === "directions to marina beach", "mistyped remembered place corrected");
assert(typo.correctSpelling("open xyzzyq") === "open xyzzyq", "unrecognized word left alone");
const locIntel = await import("../src/locationIntel");
assert(
  locIntel.joinedQueryVariants("Sivan Malay").includes("sivanmalay") &&
    locIntel.joinedQueryVariants("Sivan Malay").includes("sivanmalai"),
  "split place name gets joined + y->ai geocoder variants"
);
assert(locIntel.joinedQueryVariants("Chennai")?.length === 0, "single-token query gets no joined variant");
assert(
  locIntel.joinedQueryVariants("Sivan Malai in Piropur").includes("sivanmalai"),
  "place phrase with trailing region still yields the place-name chunk"
);

/* ---- open-chatgpt task parsing + goal cancellation / empty screen retry ---- */
assert(
  typo.correctSpelling("OpenCHAT GPT and prompt it to create a Tamil NATLA") ===
    "Open ChatGPT and prompt it to create a Tamil NATLA",
  "STT-split ChatGPT app name is normalized"
);
const chatGptParts = gl.splitTaskSeries("Open ChatGPT and prompt it to create a Tamil NATLA");
assert(
  chatGptParts.length === 2 && chatGptParts[0] === "Open ChatGPT" && /^prompt it/.test(chatGptParts[1]),
  "open ChatGPT then prompt it splits into ordered parts"
);
assert(gl.tasksLinked(chatGptParts[0], chatGptParts[1]), "prompt step is linked to the opened ChatGPT window");

const retryObs = { activeWindow: "ChatGPT", text: "Message", elements: [{ name: "Message", type: "Edit", x: 5, y: 5 }] };
let obsCalls = 0;
const retryGoalRes = await gl.runGoal(
  { goal: "open chatgpt", kind: "computer" as const, history: [], pending: null, cancelled: false },
  {
    observe: async () => (++obsCalls < 3 ? { activeWindow: "", text: "", elements: [] } : retryObs),
    act: async () => ({ ok: true }),
    decide: async () => ({ type: "done", summary: "open", evidence: "Message" }),
  }
);
assert(retryGoalRes.status === "done" && obsCalls >= 3, "transient empty screen read is retried instead of failing immediately");

let releaseDecision: (v: { type: "done"; summary: string; evidence: string }) => void = () => {};
const blockedDecision = new Promise<{ type: "done"; summary: string; evidence: string }>((res) => {
  releaseDecision = res;
});
const cancelGoalPromise = gl.runGoal(
  { goal: "long step", kind: "computer" as const, history: [], pending: null, cancelled: false },
  {
    observe: async () => retryObs,
    act: async () => ({ ok: true }),
    decide: () => blockedDecision,
  }
);
await new Promise((res) => setTimeout(res, 20));
assert(gl.cancelActiveGoal(), "cancelActiveGoal finds the running goal");
const cancelGoalRes = await cancelGoalPromise;
releaseDecision({ type: "done", summary: "late", evidence: "Message" });
assert(cancelGoalRes.status === "cancelled", "cancelActiveGoal interrupts an in-flight goal await");

/* ---- WhatsApp send tool + tool-result completion evidence ---- */
assert(
  !!tl.toolByName("whatsapp.send") && tl.CATALOG.includes("whatsapp.send"),
  "whatsapp.send tool is registered and advertised"
);
assert(
  tl.toolByName("whatsapp.send")!.render({ action: "shared", contact: "Amma", file: "C:\\Users\\me\\Downloads\\cat.png", message: "hi" }) ===
    "shared cat.png with Amma on WhatsApp with a message",
  "whatsapp share summary names file and contact"
);
const waTasks = gl.splitTaskSeries("create an image, then share it to Amma on whatsapp");
assert(
  waTasks.length === 2 && waTasks[0] === "create an image" && waTasks[1] === "share it to Amma on whatsapp",
  "whatsapp share splits as a separate task-series part"
);
assert(gl.tasksLinked(waTasks[0], waTasks[1]), "share step is linked to the created image");
let waActs = 0;
const waSession = { goal: "send hi to Amma on whatsapp", kind: "computer" as const, history: [], pending: null, cancelled: false };
const waOut = await gl.runGoal(waSession, {
  observe: async () => ({ activeWindow: "WhatsApp", text: "", elements: [] }),
  act: async () => {
    waActs++;
    return { ok: true, summary: "sent message to Amma on WhatsApp" };
  },
  decide: async () => {
    if (!waSession.history.some((s) => s.tool === "whatsapp.send")) {
      return { type: "act" as const, action: { tool: "whatsapp.send", args: { contact: "Amma", message: "hi" } } };
    }
    return { type: "done" as const, summary: "Message sent to Amma", evidence: "sent message to Amma on WhatsApp" };
  },
});
assert(waOut.status === "done" && waActs === 1, "whatsapp.send result counts as done evidence when WhatsApp exposes no screen text");

/* ---- ChatGPT prompt -> wait -> download -> verify -> share logic ---- */
assert(
  !!tl.toolByName("wait") && tl.CATALOG.includes("wait") && tl.CATALOG.includes("files.recent"),
  "wait and files.recent tools are registered and advertised"
);
const gptTasks = gl.splitTaskSeries("Open ChatGPT and prompt it to create a dense forest natural realism image and download the information");
assert(
  gptTasks.length === 3 && gptTasks[0] === "Open ChatGPT" && /^download/i.test(gptTasks[2]),
  "prompt and download split into separate task-series parts"
);
assert(gl.tasksLinked(gptTasks[1], gptTasks[2]), "download part is linked to the prompt part");
const dlShareTasks = gl.splitTaskSeries("download the file in the download folder and share the same image which you have downloaded to Amma");
assert(
  dlShareTasks.length === 2 && /^share/i.test(dlShareTasks[1]) && gl.tasksLinked(dlShareTasks[0], dlShareTasks[1]),
  "download then share splits and stays linked"
);

let waitActs = 0;
const waitOut = await gl.runGoal(
  { goal: "wait for the image", kind: "computer" as const, history: [], pending: null, cancelled: false },
  {
    observe: async () => ({ activeWindow: "Chrome", text: "Generating image 29%", elements: [] }),
    act: async (a) => {
      waitActs++;
      return { ok: true, summary: `waited ${String(a.args.seconds)}s` };
    },
    decide: async () =>
      waitActs < 2
        ? ({ type: "act" as const, action: { tool: "wait", args: { seconds: 5 } } })
        : ({ type: "done" as const, summary: "Image ready", evidence: "Generating image" }),
  }
);
assert(waitOut.status === "done" && waitActs === 2, "waiting on an unchanged progress screen does not trip the no-change loop guard");

let fileActs = 0;
const findDlOut = await gl.runGoal(
  { goal: "find the downloaded file in the downloads folder", kind: "computer" as const, history: [], pending: null, cancelled: false },
  {
    observe: async () => ({ activeWindow: "Chrome", text: "ChatGPT", elements: [] }),
    act: async () => {
      fileActs++;
      return { ok: true, summary: "recent files: C:\\Users\\me\\Downloads\\forest.png (2027-01-01 21:58)" };
    },
    decide: async (ctx) =>
      !ctx.history.some((s) => s.tool === "files.recent")
        ? ({ type: "act" as const, action: { tool: "files.recent", args: { path: "~/Downloads", days: 1 } } })
        : ({ type: "done" as const, summary: "Found C:\\Users\\me\\Downloads\\forest.png", evidence: "forest.png" }),
  }
);
assert(findDlOut.status === "done" && fileActs === 1, "files.recent proves a file result without a screen change");

let dlClaimActs = 0;
const dlClaimOut = await gl.runGoal(
  { goal: "download the image in the downloads folder", kind: "computer" as const, history: [], pending: null, cancelled: false },
  {
    observe: async () => ({ activeWindow: "Chrome", text: "ChatGPT image Download", elements: [] }),
    act: async (a) => {
      dlClaimActs++;
      if (a.tool === "files.recent") return { ok: true, summary: "recent files: C:\\Users\\me\\Downloads\\forest.png (2027-01-01 21:58)" };
      return { ok: true, summary: "clicked Download" };
    },
    decide: async (ctx) => {
      if (!ctx.history.some((s) => s.tool === "cursor.click")) {
        return { type: "act" as const, action: { tool: "cursor.click", args: { name: "Download" } } };
      }
      if (!ctx.history.some((s) => s.tool === "files.recent")) {
        if (ctx.choice?.includes("files.recent")) {
          return { type: "act" as const, action: { tool: "files.recent", args: { path: "~/Downloads", days: 1 } } };
        }
        return { type: "done" as const, summary: "Downloaded", evidence: "Download" };
      }
      return { type: "done" as const, summary: "Downloaded forest.png", evidence: "forest.png" };
    },
  }
);
assert(dlClaimOut.status === "done" && dlClaimActs === 2, "download completion requires a fresh file check after the click");

let falseDoneCalls = 0;
const falseDoneOut = await gl.runGoal(
  { goal: "do something", kind: "computer" as const, history: [], pending: null, cancelled: false },
  {
    observe: async () => ({ activeWindow: "Chrome", text: "New Tab", elements: [] }),
    act: async () => ({ ok: true }),
    decide: async () => {
      falseDoneCalls++;
      return { type: "done" as const, summary: "Done", evidence: "not visible anywhere" };
    },
  }
);
assert(falseDoneOut.status === "failed" && falseDoneCalls === 3, "repeated false done claims stop instead of looping forever");

/* ---- loop guard + fail-closed governance (OpenJarvis port) + Tamil reply lang ---- */
const lg = await import("../src/loopGuard");
const engMod = await import("../src/engine");

assert(engMod.detectLang("வணக்கம் ரூக்கி") === "en", "English-only mode replies in English even for Tamil script");
assert(engMod.detectLang("Open Google Maps", "ta") === "en", "English text stays English even if STT hint says ta");
assert(engMod.detectLang("你好") === "en", "English-only mode replies in English even for Chinese script");
assert(engMod.langName("ta").includes("Tamil"), "Tamil reply language name");

/* deterministic trivia grading: spoken answers must map to the right option */
const bones = ["150", "206", "300", "350"];
const gems = ["Gold", "Iron", "Diamond", "Quartz"];
const gases = ["Oxygen", "Nitrogen", "Carbon Dioxide", "Hydrogen"];
assert(ix.parseTriviaAnswer("Option C, I am damn sure about it.", gems) === 2, "option C maps to index 2");
assert(ix.parseTriviaAnswer("It is A, I am damn sure about it", ["Au", "Ag", "Fe", "Pt"]) === 0, "it is A maps to index 0");
assert(ix.parseTriviaAnswer("B, 206 it is", bones) === 1, "letter + value maps to option B");
assert(ix.parseTriviaAnswer("2.6 ideas", bones) === 1, "STT '2.6 ideas' fuzzy-matches 206 (option B)");
assert(ix.parseTriviaAnswer("two hundred and six", bones) === 1, "spoken number maps to 206 (option B)");
assert(ix.parseTriviaAnswer("diamond", gems) === 2, "option text maps to Diamond");
assert(ix.parseTriviaAnswer("It is a diamond", gems) === 2, "article 'a' before an option word is not option A");
assert(ix.parseTriviaAnswer("see", gems) === 2, "homophone 'see' maps to C");
assert(ix.parseTriviaAnswer("carbon dioxide", gases) === 2, "multi-word option text matches");
assert(ix.parseTriviaAnswer("I am damn sure about it", gems) === null, "no clear option returns null instead of a wrong guess");
assert(ix.isTriviaStop("Okay, stop the game, it's boring") === true, "stop/boring ends trivia");
assert(ix.isTriviaStop("Option B") === false, "plain answer is not a stop");

const guard = new lg.LoopGuard({ isPollingTool: lg.isPollingToolName });
assert(!guard.checkCall("cursor.click", { name: "Next" }).blocked, "first call allowed");
assert(!guard.checkCall("cursor.click", { name: "Next" }).blocked, "second identical call allowed");
assert(!guard.checkCall("cursor.click", { name: "Next" }).blocked, "third identical call allowed");
const warnV = guard.checkCall("cursor.click", { name: "Next" });
assert(!warnV.blocked && warnV.warned, "fourth identical call warns before blocking");
assert(guard.checkCall("cursor.click", { name: "Next" }).blocked, "fifth identical call is blocked");
for (let i = 0; i < 12; i++) {
  const v = guard.checkCall("cursor.click", { name: `Field ${i}` });
  assert(!v.blocked, "non-polling varied click never trips poll budget");
}

guard.reset();
assert(!guard.checkCall("app.focus", { name: "A" }).blocked, "ping-pong A1");
assert(!guard.checkCall("app.focus", { name: "B" }).blocked, "ping-pong B1");
assert(!guard.checkCall("app.focus", { name: "A" }).blocked, "ping-pong A2");
assert(guard.checkCall("app.focus", { name: "B" }).warned, "ping-pong warns on first cycle");
assert(guard.checkCall("app.focus", { name: "A" }).blocked, "ping-pong blocks on second cycle");

guard.reset();
for (let i = 1; i <= 5; i++) assert(!guard.checkCall("wait", { seconds: i }).blocked, "poll budget allows 5");
assert(guard.checkCall("wait", { seconds: 6 }).warned, "poll budget sixth warns");
assert(guard.checkCall("wait", { seconds: 7 }).blocked, "poll budget seventh blocks");

assert(!lg.authorizeToolCall(undefined, {}, false).allowed, "unknown tool denied");
assert(!lg.authorizeToolCall({ name: "x", permission: "auto" }, null, true).allowed, "non-object args denied");
assert(!lg.authorizeToolCall({ name: "x", permission: "weird" }, {}, true).allowed, "unknown permission denied");
assert(!lg.authorizeToolCall({ name: "files.delete", permission: "confirm" }, { path: "x" }, false).allowed, "unconfirmed gated tool denied");
assert(lg.authorizeToolCall({ name: "files.delete", permission: "confirm" }, { path: "x" }, true).allowed, "confirmed gated tool allowed");
assert(lg.authorizeToolCall({ name: "system.time", permission: "auto" }, {}, false).allowed, "auto tool allowed");

let loopGuardActs = 0;
let loopGuardTick = 0;
const loopGuardOut = await gl.runGoal(
  { goal: "keep clicking next", kind: "computer" as const, history: [], pending: null, cancelled: false },
  {
    observe: async () => ({ activeWindow: "App", text: `screen ${loopGuardTick++}`, elements: [] }),
    act: async () => {
      loopGuardActs++;
      return { ok: true, summary: "clicked" };
    },
    decide: async () => ({ type: "act" as const, action: { tool: "cursor.click", args: { name: "Next" } } }),
  }
);
assert(loopGuardOut.status === "failed" && loopGuardActs === 4, "goal loop stops on repeated identical calls after one warning");
assert(loopGuardOut.question?.includes("repeating"), "goal loop explains the loop guard stop");

/* ---- live debug log: events stored, formatted, clearable ---- */
const dbg = await import("../src/debugLog");
dbg.clearDebugEvents();
dbg.logDebug("test", "hello world", { a: 1 });
assert(dbg.getDebugEvents().length === 1 && dbg.getDebugEvents()[0].cat === "test", "debug log stores events");
assert(dbg.debugEventsText().includes("[test] hello world"), "debug log text formats event");
dbg.clearDebugEvents();
assert(dbg.getDebugEvents().length === 0, "debug log clears");

console.log("selfcheck OK");