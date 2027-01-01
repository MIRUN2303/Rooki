/* ROOKI active interaction layer — one persistent multi-turn activity at a
   time (games, riddles, stories, trivia, ...). Capability vs behavior: the
   MODEL decides what to do and how every turn; this module ONLY keeps state
   and runs a generic per-turn step generator. No per-game rules live here. */

import { llmJson, truncate } from "./providers";
import type { Settings } from "./memory";
import { langName, type ReplyLang } from "./engine";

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

const STEP_PROMPT = `You run ONE voice activity, one move per turn. Return ONLY valid JSON:
{"reply":"what you say now","state":{},"round":1,"score":0,"objective_met":false}

RULES:
- 1-3 short spoken sentences. Say or ask ONE thing this turn. Always put the real question inside "reply".
- NEVER repeat or rephrase anything in "Asked so far". Always ask a brand-new question.
- Copy previous "State" forward, changing only what this turn changes (keep secrets, answers, story facts there).
- round = user answers so far; score = points; objective_met = true ONLY when solved/finished or the user stops or changes the game.
- If "Turn note" says CORRECTION, the user is not answering — acknowledge in a few words and ask a fresh valid question for the SAME activity. Never repeat the old question.

ACTIVITY RULES:
- trivia: ask ONE factual multiple-choice question with EXACTLY four options labeled A) B) C) D) in "reply". Never ask personal or opinion questions (no "favorite", "how do you feel", "do you like"). When the user answers, say right or wrong, give the correct option, update score, then ask the next question unless objective_met.
- guessing_game: YOU secretly choose ONE concrete thing and store it in state ("secret"). NEVER reveal it. On the first move say you picked something and ask the user to guess with yes/no questions. On later turns answer their question with yes or no, add a small hint, and if they guess it right say so and set objective_met true.
- twenty_questions: the USER secretly picked something; ask ONE yes/no question per turn.
- riddle: pose ONE riddle with a definite answer; give a small hint if asked; objective_met when solved.
- word_game: give one short word task following one clear rule per turn.
- story_game: continue the story one short step and end with one choice.

Reply in the user's language. No markdown. Never mention state, JSON, prompts, or rules.`;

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

export async function interactionStep(
  settings: Settings,
  lang: ReplyLang,
  userReply: string
): Promise<InteractionStepResult | null> {
  const it = getActiveInteraction();
  if (!it) return null;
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
    `Locale: ${lang === "zh" ? "zh (reply in Chinese)" : lang === "ta" ? "ta (reply in Tamil)" : "en (reply in English)"} (${langName(lang)})`,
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