/* ROOKI active interaction layer — one persistent multi-turn activity at a
   time (games, riddles, stories, trivia, ...). Capability vs behavior: the
   MODEL decides what to do and how every turn; this module ONLY keeps state
   and runs a generic per-turn step generator. No per-game rules live here. */

import { llmJson, truncate } from "./providers";
import type { Settings } from "./memory";
import { langName, type ReplyLang } from "./engine";
import { editDistance } from "./typo";

export type InteractionType =
  | "guessing_game" // user asks yes/no questions
  | "riddle"
  | "word_game"
  | "trivia"
  | "story_game"
  | "twenty_questions";

export const INTERACTION_TYPES: InteractionType[] = [
  "guessing_game",
  "riddle",
  "word_game",
  "trivia",
  "story_game",
  "twenty_questions",
];

export interface ActiveInteraction {
  id: string;
  type: InteractionType;
  theme: string;
  objective: string;
  round: number; // full user turns so far
  score: number; // activity-dependent
  difficulty: number; // 1-5
  state: Record<string, unknown>; // model-owned private state (secret, story, ...)
  /* deterministic transcript + asked list, maintained by code so a small
     model can never lose its own question and loop it */
  history?: { role: "assistant" | "user"; text: string }[];
  asked?: string[];
  startedAt: number;
  lastAt: number;
}

const KEY = "rooki.interaction.v1";
/* a game left untouched for hours is stale — never let it hijack a new request */
const INTERACTION_TTL_MS = 2 * 60 * 60 * 1000;

let cached: ActiveInteraction | null | undefined; // undefined = not loaded

export function getActiveInteraction(): ActiveInteraction | null {
  if (cached !== undefined) return cached;
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as ActiveInteraction) : null;
    const last = parsed?.lastAt ?? parsed?.startedAt ?? 0;
    if (parsed && Date.now() - last > INTERACTION_TTL_MS) {
      localStorage.removeItem(KEY);
      cached = null;
    } else {
      cached = parsed;
    }
  } catch {
    cached = null;
  }
  return cached;
}

/* explicit "start/switch to <game>" requests — deterministic so a stale active
   activity can never swallow a request for a fresh quiz/game */
export function parseGameStart(text: string): { type: InteractionType; theme: string } | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (/\b(?:stop|end|quit|finish|cancel|exit)\b|停止|结束|不玩/.test(t)) return null;
  const cue =
    /\b(?:play|start|begin|do|run|ask me|give me|quiz me|let'?s|can we|i want(?: to)?|switch to|change to|another|new)\b|开始|来一个|玩|换个|我要/.test(
      t
    );
  if (!cue) return null;
  let type: InteractionType | null = null;
  if (/\b(?:quiz(?:zes)?|trivia|random questions?|general knowledge questions?)\b/.test(t)) type = "trivia";
  else if (/\b(?:guessing game|guess(?:ing)? game)\b/.test(t)) type = "guessing_game";
  else if (/\b(?:20 questions|twenty questions)\b/.test(t)) type = "twenty_questions";
  else if (/\b(?:riddle|riddles)\b/.test(t)) type = "riddle";
  else if (/\b(?:word game|word games|spelling game)\b/.test(t)) type = "word_game";
  else if (/\b(?:story game|story games|tell me a story game)\b/.test(t)) type = "story_game";
  else if (/\b(?:ask me|give me)\s+(?:some\s+)?questions?\b/.test(t)) type = "trivia";
  if (!type) return null;
  const theme = t.match(/\b(?:about|on)\s+(.+?)[?.!]*$/)?.[1]?.trim() ?? "";
  return { type, theme };
}

function saveInteraction(it: ActiveInteraction | null): void {
  if (it) {
    it.lastAt = Date.now();
    localStorage.setItem(KEY, JSON.stringify(it));
  } else {
    localStorage.removeItem(KEY);
  }
  cached = it;
}

export function startInteraction(type: InteractionType, theme = "", objective = ""): ActiveInteraction {
  const it: ActiveInteraction = {
    id: "ix" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    type,
    theme,
    objective,
    round: 1,
    score: 0,
    difficulty: 3,
    state: {},
    history: [],
    asked: [],
    startedAt: Date.now(),
    lastAt: Date.now(),
  };
  saveInteraction(it);
  return it;
}

export function updateInteraction(patch: Partial<ActiveInteraction>): ActiveInteraction | null {
  const it = getActiveInteraction();
  if (!it) return null;
  Object.assign(it, patch);
  saveInteraction(it);
  return it;
}

export function stopInteraction(): ActiveInteraction | null {
  const it = getActiveInteraction();
  saveInteraction(null);
  return it;
}

export function formatInteraction(it: ActiveInteraction): string {
  const mins = Math.round((Date.now() - it.lastAt) / 60000);
  const last = it.asked?.length ? it.asked[it.asked.length - 1] : "";
  return `type=${it.type}${it.theme ? `, theme=${it.theme}` : ""}, round=${it.round}, score=${it.score}, difficulty=${it.difficulty}/5 (active ${mins}min ago)${last ? `; last question: "${truncate(last, 160)}" — do NOT repeat it` : ""}`;
}

/* ---------------- generic per-turn step generator ---------------- */

const STEP_PROMPT = `You run ONE voice activity, one move per turn, like a close friend playing along. Return ONLY valid JSON:
{"reply":"what you say now","state":{},"round":1,"score":0,"objective_met":false}

RULES:
- 1-3 short, natural spoken sentences. Say or ask ONE thing this turn. Always put the real question inside "reply".
- Sound like a real friend, not a quiz bot: react to what they actually said, match their mood — laugh, tease lightly, cheer them on, or give a tiny honest hint/advice when it fits. Playful nicknames and a bit of banter are welcome; never cruel, never canned.
- NEVER repeat or rephrase anything in "Asked so far". Always ask a brand-new question.
- Copy previous "State" forward, changing only what this turn changes (keep secrets, answers, story facts there).
- round = user answers so far; score = points; objective_met = true ONLY when solved/finished or the user stops or changes the game.
- If "Turn note" says CORRECTION, the user is not answering — acknowledge in a few words and ask a fresh valid question for the SAME activity. Never repeat the old question.

ACTIVITY RULES:
- guessing_game: YOU secretly choose ONE concrete thing and store it in state ("secret"). NEVER reveal it. On the first move say you picked something and ask the user to guess with yes/no questions. On later turns answer their question with yes or no, add a small hint, and if they guess it right say so and set objective_met true.
- twenty_questions: the USER secretly picked something; ask ONE yes/no question per turn.
- riddle: pose ONE riddle with a definite answer; give a small hint if asked; objective_met when solved.
- word_game: give one short word task following one clear rule per turn.
- story_game: continue the story one short step and end with one choice.

Reply in English only. No markdown. Never mention state, JSON, prompts, or rules.`;

/* user messages that are about the activity itself, not answers to it */
const CORRECTION_RE =
  /(i (?:meant|said|wanted|asked|told you)|that'?s not (?:what|it)|not what i|you (?:repeated|already asked|asked (?:the )?same)|wrong question|first question|ask me (?:the|a|another|the first|a proper)|ask (?:a|another|the) (?:first )?question|proper question|real question|the same question|listen to me|stop repeating|quiz game|clues? game|我(?:说的|要的)是|我问的是|不是这个|你重复了|重新问|第一个问题)/i;

export function isCorrectionMeta(reply: string): boolean {
  return !!reply.trim() && CORRECTION_RE.test(reply);
}

const normText = (s: string): string => s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ").trim();
const questionPart = (s: string): string => normText((s.match(/[^.!?]*\?/g) ?? []).join(" "));

function isRepeated(reply: string, asked: string[]): boolean {
  const n = normText(reply);
  const q = questionPart(reply);
  return asked.some((a) => {
    const na = normText(a);
    const qa = questionPart(a);
    if (na === n || (q && qa && qa === q)) return true;
    if (q && qa && qa.length > 12 && (n.includes(qa) || na.includes(q))) return true;
    const aWhy = q ? q.split(" ").filter((w) => w.length > 3) : [];
    const bWhy = qa ? qa.split(" ").filter((w) => w.length > 3) : [];
    if (aWhy.length >= 2 && bWhy.length >= 2) {
      const overlap = aWhy.filter((w) => bWhy.includes(w)).length;
      if (overlap / Math.max(aWhy.length, bWhy.length) >= 0.8) return true;
    }
    return false;
  });
}

function validateReply(type: InteractionType, reply: string, asked: string[]): string | null {
  if (!reply.trim()) return "empty reply";
  if (isRepeated(reply, asked)) return "it repeats a question you already asked";
  const needsQuestion = type === "trivia" || type === "twenty_questions" || type === "guessing_game" || type === "riddle";
  if (needsQuestion && !/\?/.test(reply)) return "you must actually ask a question ending with ?";
  if (
    (type === "guessing_game" || type === "trivia") &&
    /\b(?:what(?:'s| is) my name|who am i|my (?:name|age|favorite))\b/i.test(reply)
  )
    return "never ask the user a personal question like their name — this is a game/quiz question";
  if (type === "trivia") {
    if (/\b(favorite|favourite|how do you feel|what do you like|do you like|how are you)\b/i.test(reply))
      return "trivia must be a factual multiple-choice question, not a personal/opinion question";
    const labels = new Set(
      (reply.match(/(?:^|[\s(])([A-Da-d])[).]/g) ?? []).map((m) => m.trim().replace(/^[(]/, "").charAt(0).toUpperCase())
    );
    if (labels.size < 4) return "trivia must list four options labeled A) B) C) D) in the reply";
  }
  return null;
}

const SOCIAL_RE =
  /\b(?:how (?:are|is|was|'s) (?:you|your (?:day|morning|evening|afternoon|night)|it going)|how(?:'s| is) it going|what(?:'s| is) up|hello|hi|hey|good (?:morning|evening|afternoon|night)|thanks|thank you|who are you|what are you|what can you do|do you (?:remember|know)|remember (?:that|my)|what(?:'s| is) my name|who am i|call me|my name is|i(?:'m| am) (?:fine|good|okay|ok|tired|bored|sad|happy)|how do you feel|tell me (?:a joke|about yourself))\b|你好|嗨|在吗|今天怎么样|谢谢|你是谁|你记得|我叫什么|我是谁/i;

const GAME_TALK_RE =
  /\b(?:hint|clue|secret|answer|guess|question|quiz|game|round|score|option|choices?|is it|is this|are they|does it|can it|has it|was it|give up|i think|maybe|probably|correct|wrong|right)\b|提示|谜底|答案|猜|问题|选项/i;

const ASSISTANT_ASK_RE =
  /^(?:what(?:'s| is| are)?|who|where|when|why|how|which|is|are|can|could|do|does|did|will|would|should|tell me|show me|remind|play|open|set|start|research|search|draw|make|write|find|give me|translate)\b/i;

/* user changed topic / is chatting with the assistant — a running game must
   not swallow this message (weak models follow the active-game context) */
export function isInteractionInterrupt(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (parseGameStart(t)) return true;
  if (isCorrectionMeta(t)) return false;
  if (GAME_TALK_RE.test(t)) return false;
  if (SOCIAL_RE.test(t)) return true;
  if (ASSISTANT_ASK_RE.test(t)) return true;
  if (/\?\s*$/.test(t)) return t.split(/\s+/).filter(Boolean).length > 4;
  return false;
}

export interface InteractionStepResult {
  reply: string;
  ended: boolean;
}

/* ---------------- deterministic trivia ----------------
   The old flow let the model grade spoken answers, so "B, 206" was marked
   wrong and question facts drifted. Questions are generated as structured JSON
   and graded in code here; the model only writes fresh questions. */

interface PendingTrivia {
  question: string;
  options: string[];
  answerIndex: number;
  explanation: string;
}

const LETTERS = ["A", "B", "C", "D"];

const TRIVIA_Q_PROMPT = `You write ONE short multiple-choice trivia question for a spoken quiz. Reply ONLY with valid JSON:
{"question":"...","options":["...","...","...","..."],"answer_index":0,"explanation":"one short sentence why the answer is right"}
Rules:
- English only. Factual, unambiguous, well-known answer.
- Re-check carefully that answer_index (0-3) points to the factually correct option.
- Four short options WITHOUT A) / B) labels. Question ends with a question mark.
- explanation: max 15 words.
- Do not repeat any question in the "Already asked" list.`;

const TRIVIA_STOP_RE =
  /\b(?:stop|quit|end|exit|cancel|enough|i'?m done|i am done|done with (?:this|the quiz|the game|it)|no more (?:questions|quiz|game)|not interested|boring|bored)\b/i;

export function isTriviaStop(reply: string): boolean {
  return TRIVIA_STOP_RE.test(reply.trim());
}

const NUM_WORDS: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const TENS = new Set(["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]);

function numberRunValue(run: string[]): string | null {
  const words = run.filter((w) => w !== "and");
  if (!words.length) return null;
  if (words.includes("hundred")) {
    const idx = words.indexOf("hundred");
    const head = idx > 0 && words[idx - 1] in NUM_WORDS ? NUM_WORDS[words[idx - 1]] : 1;
    const restWords = words.slice(idx + 1);
    const rest = restWords.length ? Number(numberRunValue(restWords) ?? "0") : 0;
    return String(head * 100 + rest);
  }
  if (words.length === 1) {
    const w = words[0];
    return w in NUM_WORDS ? String(NUM_WORDS[w]) : null;
  }
  if (words.every((w) => w in NUM_WORDS && NUM_WORDS[w] < 10)) {
    return words.map((w) => String(NUM_WORDS[w])).join("");
  }
  let total = 0;
  let ok = true;
  for (const w of words) {
    if (TENS.has(w)) total += NUM_WORDS[w];
    else if (w in NUM_WORDS && NUM_WORDS[w] < 10) total += NUM_WORDS[w];
    else if (w in NUM_WORDS && NUM_WORDS[w] >= 10 && NUM_WORDS[w] < 20) total += NUM_WORDS[w];
    else ok = false;
  }
  return ok ? String(total) : null;
}

function wordsToDigits(text: string): string {
  const tokens = text.split(" ").filter(Boolean);
  const out: string[] = [];
  let i = 0;
  const isNum = (w: string) => w in NUM_WORDS || w === "hundred";
  while (i < tokens.length) {
    if (!isNum(tokens[i])) {
      out.push(tokens[i]);
      i++;
      continue;
    }
    const run: string[] = [];
    while (i < tokens.length && (isNum(tokens[i]) || (run.length > 0 && tokens[i] === "and"))) {
      if (tokens[i] !== "and") run.push(tokens[i]);
      i++;
    }
    out.push(numberRunValue(run) ?? run.join(" "));
  }
  return out.join(" ");
}

const normTrivia = (s: string): string =>
  s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

const CHOICE_FILLER = new Set([
  "it", "is", "im", "i'm", "am", "for", "sure", "damn", "definitely", "please", "option", "answer",
  "the", "my", "final", "of", "course", "think", "guess", "i", "so", "yeah", "yes", "um", "uh",
  "thats", "that's", "a", "an", "go", "with", "pick", "choose",
]);
const LETTER_HOMOPHONES: Record<string, string> = { ay: "a", aye: "a", be: "b", bee: "b", see: "c", sea: "c", dee: "d", de: "d" };
const OPTION_STOPWORDS = new Set(["the", "and", "of", "a", "an", "is", "are", "to", "in", "or"]);

/* Map a spoken/typed answer to a 0-based option index, or null if it isn't a clear answer. */
export function parseTriviaAnswer(reply: string, options: string[]): number | null {
  if (!reply.trim() || options.length === 0) return null;
  const raw = normTrivia(reply);
  if (!raw) return null;
  const tokens = wordsToDigits(raw).split(" ").filter(Boolean);
  const rawTokens = raw.split(" ").filter(Boolean);
  const letterIndex = (ch: string) => LETTERS.indexOf(ch.toUpperCase());

  /* "Option C", "it is A", "I choose B", "answer is D" */
  const strong = raw.match(
    /\b(?:option|choice|letter|answer(?:\s+is)?|it'?s|it\s+is|i\s+choose|i\s+pick|i\s+say|my\s+answer\s+is|go\s+with|going\s+with)\s+([a-d])\b(?:\s+(\S+))?/
  );
  if (strong) {
    const ch = strong[1];
    const next = strong[2] ?? "";
    /* "it is a diamond" uses the article "a", not option A */
    const articleTrap = ch === "a" && next && !CHOICE_FILLER.has(next) && !/^\d+$/.test(next);
    if (!articleTrap) return letterIndex(ch);
  }

  /* bare letter / "b 206 it is" / "see", "be" etc. */
  if (rawTokens.length >= 1) {
    const first = rawTokens[0];
    if (first.length === 1 && first >= "a" && first <= "d") {
      const next = rawTokens[1] ?? "";
      const articleTrap = first === "a" && next && !CHOICE_FILLER.has(next) && !/^\d+$/.test(next);
      if (!articleTrap) return letterIndex(first);
    }
    if (first in LETTER_HOMOPHONES) return letterIndex(LETTER_HOMOPHONES[first]);
  }

  /* option text match: full phrase, then all significant tokens, then a unique token */
  const normOpts = options.slice(0, 4).map((o) => wordsToDigits(normTrivia(o)));
  const t = tokens.join(" ");
  for (let i = 0; i < normOpts.length; i++) {
    const no = normOpts[i];
    if (no && ` ${t} `.includes(` ${no} `)) return i;
  }
  const tokenSet = new Set(tokens);
  const optTokens = normOpts.map((no) => no.split(" ").filter((w) => (w.length >= 2 || /^\d+$/.test(w)) && !OPTION_STOPWORDS.has(w)));
  for (let i = 0; i < optTokens.length; i++) {
    const need = optTokens[i];
    if (need.length && need.every((w) => tokenSet.has(w))) return i;
  }
  const partial: number[] = [];
  for (let i = 0; i < optTokens.length; i++) {
    if (optTokens[i].some((w) => tokenSet.has(w))) partial.push(i);
  }
  if (partial.length === 1) return partial[0];

  /* "option 2" / bare "2" (A=1 ... D=4) */
  const numIdx = t.match(/\b(?:option|number|choice)\s+([1-4])\b/) ?? t.match(/^([1-4])$/);
  if (numIdx) return Number(numIdx[1]) - 1;

  /* fuzzy numeric: STT writes "206" as "2.6" -> digits "26", one edit from "206" */
  const replyDigits = (raw.match(/\d+/g) ?? []).join("");
  if (replyDigits.length >= 2) {
    const hits: number[] = [];
    normOpts.forEach((no, i) => {
      const d = (no.match(/\d+/g) ?? []).join("");
      if (d.length >= 2 && Math.abs(d.length - replyDigits.length) <= 1 && editDistance(d, replyDigits) <= 1) hits.push(i);
    });
    if (hits.length === 1) return hits[0];
  }
  return null;
}

function getPendingTrivia(it: ActiveInteraction): PendingTrivia | null {
  const p = (it.state as { trivia?: unknown } | undefined)?.trivia as Partial<PendingTrivia> | null | undefined;
  if (!p || typeof p.question !== "string" || !Array.isArray(p.options) || p.options.length !== 4) return null;
  if (!p.options.every((o) => typeof o === "string" && o.trim())) return null;
  if (!Number.isInteger(p.answerIndex) || (p.answerIndex as number) < 0 || (p.answerIndex as number) > 3) return null;
  return {
    question: p.question,
    options: p.options as string[],
    answerIndex: p.answerIndex as number,
    explanation: typeof p.explanation === "string" ? p.explanation : "",
  };
}

function formatChoices(options: string[]): string {
  return options
    .slice(0, 4)
    .map((o, i) => `${LETTERS[i]}) ${o}`)
    .join(", ")
    .replace(/, ([^,]*)$/, ", or $1");
}

function formatTriviaQuestion(q: PendingTrivia, num: number): string {
  const stem = q.question.trim();
  const withQ = /\?$/.test(stem) ? stem : `${stem}?`;
  return `Question ${num}: ${withQ} ${formatChoices(q.options)}?`;
}

/* Resolve an answer against the active trivia question without the brain. */
export function activeTriviaAnswer(reply: string): number | null {
  const it = getActiveInteraction();
  if (!it || it.type !== "trivia") return null;
  const pending = getPendingTrivia(it);
  return pending ? parseTriviaAnswer(reply, pending.options) : null;
}

const cleanTriviaOption = (s: string): string => s.replace(/^\s*[A-Da-d][).:\-]\s*/, "").replace(/\s+/g, " ").trim();

async function makeTriviaQuestion(settings: Settings, it: ActiveInteraction): Promise<PendingTrivia | null> {
  const askedList = (it.asked ?? []).slice(-6).map((a) => `- ${truncate(a, 160)}`).join("\n") || "(none yet)";
  let extra = "";
  let lastProblem = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const q = await llmJson<{ question?: unknown; options?: unknown; answer_index?: unknown; explanation?: unknown }>(
      settings,
      TRIVIA_Q_PROMPT,
      `Already asked:\n${askedList}\n\nWrite the next trivia question.${extra}`,
      { purpose: "interaction", maxTokens: 260, temperature: 0.7, timeoutMs: 90000 }
    );
    const question = typeof q?.question === "string" ? q.question.trim().replace(/\s+/g, " ") : "";
    const options = Array.isArray(q?.options) ? q.options.map((o) => cleanTriviaOption(String(o ?? ""))) : [];
    const idx = Number(q?.answer_index);
    if (question && options.length === 4 && options.every(Boolean) && Number.isInteger(idx) && idx >= 0 && idx <= 3) {
      return {
        question,
        options,
        answerIndex: idx,
        explanation: typeof q?.explanation === "string" ? q.explanation.trim() : "",
      };
    }
    lastProblem = !question
      ? "question was empty"
      : options.length !== 4 || !options.every(Boolean)
        ? "options must be exactly four non-empty strings"
        : "answer_index must be an integer 0-3";
    extra = `\n\nYour previous output was invalid (${lastProblem}). Return valid JSON with four clean options and answer_index 0-3.`;
  }
  return null;
}

const TRIVIA_RIGHT = [
  (l: string, a: string) => `Yep, ${l}) ${a} — you got it.`,
  (l: string, a: string) => `That's right, ${l}) ${a}.`,
  (l: string, a: string) => `${l}) ${a}, correct — nice one.`,
];
const TRIVIA_WRONG = [
  (l: string, a: string) => `Ah, not quite — it's ${l}) ${a}.`,
  (l: string, a: string) => `Close, but the answer is ${l}) ${a}.`,
  (l: string, a: string) => `Nope — it's ${l}) ${a}.`,
];

async function triviaStep(settings: Settings, it: ActiveInteraction, userReply: string): Promise<InteractionStepResult | null> {
  const replyIn = userReply.trim();
  const meta = isCorrectionMeta(replyIn);

  if (replyIn && !meta && isTriviaStop(replyIn)) {
    const score = it.score;
    stopInteraction();
    return {
      reply: score > 0 ? `Alright, stopping the quiz. You got ${score} right — not bad.` : "Alright, stopping the quiz.",
      ended: true,
    };
  }

  let pending = getPendingTrivia(it);
  const asked = it.asked ?? [];
  let prefix = "";
  let round = it.round;

  if (pending && replyIn && !meta) {
    const picked = parseTriviaAnswer(replyIn, pending.options);
    if (picked === null) {
      return {
        reply: `I didn't catch a clear answer — was it ${formatChoices(pending.options)}?`,
        ended: false,
      };
    }
    const correct = picked === pending.answerIndex;
    const letter = LETTERS[pending.answerIndex];
    const right = pending.options[pending.answerIndex];
    if (correct) it.score += 1;
    const line = (correct ? TRIVIA_RIGHT : TRIVIA_WRONG)[it.round % 3](letter, right);
    const why = pending.explanation ? ` ${pending.explanation.replace(/[\s.]+$/, "")}.` : "";
    prefix = `${line}${why} `;
    round = it.round + 1;
    pending = null;
  } else if (meta) {
    prefix = "Okay, fresh question. ";
  } else if (!pending && replyIn) {
    round = it.round + 1;
  }

  const q = await makeTriviaQuestion(settings, it);
  if (!q) {
    if (!prefix) return null;
    /* graded this turn, but the next question failed to generate: keep the score */
    it.round = round;
    it.state = { ...(it.state ?? {}), trivia: null };
    it.history = [
      ...(it.history ?? []),
      { role: "user" as const, text: userReply },
      { role: "assistant" as const, text: prefix.trim() },
    ].slice(-8);
    saveInteraction(it);
    return { reply: prefix.trim(), ended: false };
  }

  const reply = `${prefix}${formatTriviaQuestion(q, round)}`;
  it.round = round;
  it.state = { ...(it.state ?? {}), trivia: q };
  it.history = [
    ...(it.history ?? []),
    ...(replyIn ? [{ role: "user" as const, text: userReply }] : []),
    { role: "assistant" as const, text: reply },
  ].slice(-8);
  it.asked = [...asked, q.question].slice(-8);
  saveInteraction(it);
  return { reply, ended: false };
}

export async function interactionStep(
  settings: Settings,
  lang: ReplyLang,
  userReply: string
): Promise<InteractionStepResult | null> {
  const it = getActiveInteraction();
  if (!it) return null;
  if (it.type === "trivia") return triviaStep(settings, it, userReply);
  const meta = isCorrectionMeta(userReply);
  const asked = it.asked ?? [];
  const history = (it.history ?? [])
    .slice(-4)
    .map((t) => `${t.role === "user" ? "User" : "You"}: ${truncate(t.text, 150)}`)
    .join("\n");
  const base = [
    `Activity type: ${it.type}`,
    `Theme/topic: ${it.theme || "(none)"}`,
    `Objective: ${it.objective || "have a fun round"}`,
    `Difficulty: ${it.difficulty}/5`,
    `Current round: ${it.round}`,
    `Current score: ${it.score}`,
    `State: ${JSON.stringify(it.state ?? {})}`,
    `History:\n${history || "(none yet)"}`,
    `Asked so far:\n${asked.length ? asked.map((a) => `- ${truncate(a, 180)}`).join("\n") : "(none yet)"}`,
    `Locale: en (reply in English only) (${langName(lang)})`,
    "",
    meta
      ? `Turn note: CORRECTION — the user is NOT answering; they are fixing the activity. Acknowledge briefly and ask a fresh, valid ${it.type} question. Do not repeat any old question, do not count this as a round.\nUser said: "${truncate(userReply, 300)}"`
      : `User's latest reply: "${truncate(userReply, 300)}"`,
  ].join("\n");

  const clean = (s: string) => s.replace(/[*_#>`~]/g, "").replace(/\s{2,}/g, " ").trim();
  async function call(extra: string) {
    return llmJson<{
      reply?: string;
      state?: Record<string, unknown>;
      round?: number;
      score?: number;
      objective_met?: boolean;
    }>(settings, STEP_PROMPT, base + extra, {
      purpose: "interaction",
      maxTokens: 320,
      temperature: 0.5,
      timeoutMs: 90000,
    });
  }

  const res = await call("");
  if (!res || typeof res.reply !== "string" || !res.reply.trim()) return null;
  let reply = clean(res.reply);
  let problem = validateReply(it.type, reply, asked);
  if (problem) {
    /* one strict retry: reject repeats / missing question / opinion "quiz" */
    const retry = await call(
      `\n\nYour previous reply was REJECTED: ${problem}. Previous reply: "${truncate(reply, 200)}". Write a completely new valid reply now for the ${it.type} activity.`
    );
    const fixed = retry && typeof retry.reply === "string" ? clean(retry.reply) : "";
    /* never speak a rejected (repeated/invalid) move — fail the turn instead */
    if (!fixed || validateReply(it.type, fixed, asked)) return null;
    reply = fixed;
    Object.assign(res, retry);
  }

  it.state = res.state ?? it.state;
  if (userReply.trim() && !meta) it.round = it.round + 1;
  it.score = Number.isFinite(Number(res.score)) ? Number(res.score) : it.score;
  it.history = [
    ...(it.history ?? []),
    ...(userReply.trim() ? [{ role: "user" as const, text: userReply }] : []),
    { role: "assistant" as const, text: reply },
  ].slice(-8);
  it.asked = [...asked, reply].slice(-6);
  const ended = res.objective_met === true;
  if (ended) saveInteraction(null);
  else saveInteraction(it);
  return { reply, ended };
}