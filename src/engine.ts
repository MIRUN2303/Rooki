/* Intent detection, simulated research engine, and canned data packs.
   Everything is bilingual [en, zh]; the UI picks the side matching the input. */

import { detectIdentityUpdate } from "./memory";

export type Lang = "en" | "zh";
export type ReplyLang = Lang | "ta";
export type Bi = { en: string; zh: string };
export const bi = (en: string, zh: string): Bi => ({ en, zh });

/* Reply language from the user's own words (script first, STT hint second). */
export function detectLang(text: string, hint?: string): ReplyLang {
  if (/[\u0B80-\u0BFF]/.test(text)) return "ta";
  if (/[\u4e00-\u9fa5]/.test(text)) return "zh";
  if (hint?.toLowerCase() === "ta" && /[\u0B80-\u0D7F]/.test(text)) return "ta";
  return "en";
}

export function langName(lang: ReplyLang): string {
  return lang === "ta" ? "Tamil (தமிழ்)" : lang === "zh" ? "Chinese" : "English";
}

export type Intent =
  | "research"
  | "compare"
  | "summarize"
  | "sources"
  | "closeResearch"
  | "youtube"
  | "music"
  | "remember"
  | "recall"
  | "whoami"
  | "time"
  | "map"
  | "chat";

export interface SourceRef {
  name: string;
  kind: Bi;
  time: string;
  url?: string;
  domain?: string;
  excerpt?: string;
}
export interface Stat {
  label: Bi;
  value: string;
}
export interface BarItem {
  label: Bi;
  value: number;
}
export interface DonutSlice {
  label: Bi;
  value: number;
}
export type ChartKind = "bars" | "line" | "donut";
export interface ChartData {
  kind: ChartKind;
  title: Bi;
  subtitle?: Bi;
  labels?: string[];
  bars?: BarItem[];
  points?: number[];
  donut?: DonutSlice[];
  max?: number;
  horizontal?: boolean;
  colors?: string[];
}
export interface ResearchResult {
  topic: Bi;
  answer: Bi;
  summary: Bi;
  report?: Bi;
  sources: SourceRef[];
  stats: Stat[];
  chart: ChartData;
}

/* ---------------- intent detection ---------------- */

export function detectIntent(raw: string): Intent {
  const t = raw.toLowerCase();
  if (/close research|hide research|dismiss|关闭|收起|关掉/.test(t))
    return "closeResearch";
  if (/(summarize|summary|recap|总结|概括|汇总)/.test(t)) return "summarize";
  if (/(sources|citations|references|来源|出处|引用|源)/.test(t))
    return "sources";
  if (/(comparison|compare|\bvs\.?|versus|chart|graph|pie|donut|percentage|percent|breakdown|图表|对比|比较|哪个更好|饼图|占比|比例|百分比)/.test(t))
    return "compare";
  if (
    detectIdentityUpdate(raw) ||
    /^(?:hey\s+\w+[,\s]+)?(?:please\s+)?(?:remember(?!\s+(?:me|us)\b)|note that|save (?:it|this|that)?\s*(?:to|in|into)?\s*(?:your\s+|the\s+)?memory|store (?:it|this|that)\s+in\s+(?:your\s+)?memory|keep (?:this|it) in mind)|^(?:请)?(?:记住|记下|记得这个|存到记忆|保存到记忆)/i.test(t)
  )
    return "remember";
  if (/(what(?:'s| is) my name|who am i|who is your master|who is my|do you (?:remember|know) my name|do you remember me|你知道我的名字|我是谁|你的主人|我叫什么)/.test(t))
    return "whoami";
  if (/(what do you remember|do you remember|can you remember|what did i tell you|recall|remembered|你记得|记住了什么|你记住了)/.test(t))
    return "recall";
  if (/(where is|where's|where are|locate|find .* on (the )?map|show .* on (the )?map|directions? to|navigate to|take me to|在哪|位置|定位|导航|地图)/.test(t))
    return "map";
  if (/(youtube|yt video|youtube video|video of|watch .* on youtube|看视频|视频)/.test(t))
    return "youtube";
  if (/(play music|play a song|play some music|play .* on (spotify|music)|music|song|音乐|播放|放歌|点歌)/.test(t))
    return "music";
  if (/(research|search|investigate|find out|look up|研究|搜索|查一下|调查|检索)/.test(t))
    return "research";
  return "chat";
}

/* strip the command words so "research about Buddha" -> "Buddha" */
export function researchPayload(text: string): string {
  return text
    .replace(/^(research|search|investigate|find out|look up|tell me about|study|explain|what is|what are|who was|who is|研究|搜索|查一下|调查|检索|介绍一下|说说|解释一下)\s*/i, "")
    .replace(/^(about|on|regarding|for|the|a|an|please|me|more|now|一下)\s+/i, "")
    .replace(/\b(about|on|regarding|please|me|now|the|a|an)\b/gi, " ")
    .replace(/^关于\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/* reference-style follow-ups ("tell me more about his teachings") that should
   reuse the stored research context instead of starting from zero */
export function researchFollowUp(text: string): boolean {
  return /(tell me more|more about|more details|elaborate|continue|expand|follow.?up|详细|更多|继续说|继续讲|还有|他的|她的|它的|那个|这个)/i.test(text);
}

/* ---------------- canned chat replies ---------------- */

export type Names = { assistant: string; master: string };

export function chatReply(text: string, lang: Lang, names: Names): string {
  const t = text.toLowerCase();
  const L = lang;
  const me = names.assistant || "ROOKI";
  if (/(can you hear me|are you there|are you listening|do you hear|hear me|you there|听得见|听得到|在吗|在不在|你能听到)/.test(t))
    return L === "en" ? "Yeah, I can hear you. What's up?" : "嗯，能听到。怎么了？";
  if (/(hello|hi|hey|你好|嗨|哈喽|您好)/.test(t))
    return L === "en" ? "Hey! What's up?" : "嗨！有什么需要？";
  if (/(who are you|what are you|你是谁|你是什么)/.test(t))
    return L === "en" ? `I'm ${me}.` : `我是 ${me}。`;
  if (/(who am i|my name|我是谁|我叫)/.test(t)) return whoAmIReply(names, lang);
  if (/(can you help me|help me|帮我|能帮我|help)/.test(t))
    return L === "en" ? "Yeah, of course. What's going on?" : "当然可以。怎么了？";
  if (/(how are you|how's it going|how is it going|how's your day|how is your day|how do you feel|你怎么样|你好吗)/.test(t))
    return L === "en" ? "Doing well. What's on your mind?" : "挺好的。你在想什么？";
  if (/(thank|thanks|谢谢|多谢)/.test(t))
    return L === "en" ? "Anytime." : "不客气。";
  if (/(i'm lonely|im lonely|so lonely|好孤单|好孤独|寂寞)/.test(t))
    return L === "en" ? "Yeah. I'm here. Want to talk for a bit?" : "嗯，我在这儿。想聊会儿吗？";
  if (/(i'm bored|im bored|so bored|好无聊|无聊)/.test(t))
    return L === "en" ? "Let's fix that. Music, a video, or something interesting to explore?" : "那就来点有意思的？音乐、视频，还是研究点什么？";
  if (/(i'm (so |really |very )?(tired|exhausted)|so tired|好累|好困|累死)/.test(t))
    return L === "en" ? "Yep, sounds like a long day. Want me to keep it simple for a bit?" : "听起来是漫长的一天。要我简单一点吗？";
  if (/(frustrated|annoying|stupid|sucks|not working|气死|烦|出问题|不行|坏了)/.test(t))
    return L === "en" ? "Yeah, that's frustrating. Let's sort it out — what's going on?" : "确实烦人。咱们把它解决掉——发生什么了？";
  if (/(what can you do|capabilities|abilities|what do you do|你能做什么|你会什么|你能干什么)/.test(t))
    return L === "en" ? "I can look things up for you, find music and videos, and remember what you tell me. What do you need?" : "我可以帮你查资料、找音乐和视频，也能记住你告诉我的事。你需要什么？";
  return L === "en" ? "Yep, I got you. What do you mean exactly?" : "明白了。你具体想做什么？";
}

export function whoAmIReply(names: Names, lang: Lang): string {
  return lang === "en"
    ? `You're ${names.master || "my master"} — I've got that saved.`
    : `你是 ${names.master || "我的主人"}——我已记住了。`;
}

export function rememberedReply(text: string, lang: Lang): string {
  return lang === "en"
    ? `Got it — remembered: "${text}".`
    : `记住了：「${text}」。`;
}

export function recallReply(items: { kind: string; text: string }[], lang: Lang): string {
  if (!items.length)
    return lang === "en"
      ? "I don't remember anything about that yet. Tell me and I'll keep it in memory."
      : "我暂时没有记住相关信息。告诉我，我会存进记忆。";
  const list = items.map((i) => i.text).join(" · ");
  return lang === "en" ? `From memory: ${list}` : `从记忆中：${list}`;
}

export function openReply(kind: "youtube" | "music", query: string, lang: Lang): string {
  const target = kind === "youtube" ? "YouTube" : "YouTube Music";
  return lang === "en"
    ? `Opening ${target} for "${query}" in a new tab.`
    : `正在新标签页打开 ${target}，搜索「${query}」。`;
}

/* strip the command words so "remember that X" -> "X" */
export function rememberPayload(text: string): string {
  return text
    .replace(
      /^(?:please\s+)?(?:save (?:it|this|that)?\s*(?:to|in|into)?\s*(?:your\s+|the\s+)?memory|store (?:it|this|that)\s+in\s+(?:your\s+)?memory|keep (?:this|it) in mind|remember that|note that|remember this|remember|记住|记下|请记住|帮我记住)[:,]?\s*/i,
      ""
    )
    .replace(/^that\s+/i, "")
    .replace(/\s+$/g, "")
    .trim();
}

export function openPayload(text: string): string {
  return text
    .toLowerCase()
    .replace(/^(play|show|open|search|find|bring|watch|put on|播放|放|打开|搜|找)\s+/gi, "")
    .replace(/\b(on youtube|from youtube|on spotify|on youtube music|in youtube|youtube|music|video|song|a|an|the|please|for me|now)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function mapPayload(text: string): string {
  return text
    .replace(/^(where is|where's|where are|locate|find|show me|show|take me to|navigate to|directions? to|在哪|位置|定位|导航到?)\s*/i, "")
    .replace(/\b(on the map|on map|on a map|please|for me|the|a|an)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface RouteRequest {
  from: string; /* "here" = live device position, otherwise a place name */
  to: string;
}

const LIVE_ORIGIN =
  /^(?:here|from\s+here|my\s+(?:current\s+|live\s+)?location|current\s+location|current\s+position|where\s+i\s+am|my\s+place)$/i;

/* Direct route commands ("directions to X", "direct me to X", "from here how
   can I reach X", "from A to B") -> origin + destination. Origin "here" means
   the live device position. Tolerant of spoken filler and mangled STT verbs. */
export function parseRouteRequest(raw: string): RouteRequest | null {
  const original = String(raw ?? "").trim();
  if (!original || /[\u4e00-\u9fa5]/.test(original)) return null;
  const hasRouteIntent =
    /\b(?:directions?|routes?|way|navigate|navigation|drive|driving|walk|walking|travel|take|bring|guide|direct|get|go|reach|beach)\b/i.test(original);
  let s = original
    .replace(/[.!?,;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  /* peel request scaffolding: "wanted you to find me ...", "can you show me ..." */
  for (let i = 0; i < 5; i++) {
    const next = s
      .replace(/^(?:please|hey\s+rooki|rooki|ok(?:ay)?)[,\s]+/i, "")
      .replace(/^(?:i\s+)?(?:wanted|want|would\s+like|need|'d\s+like|would\s+love|like)\s+(?:you\s+)?(?:to\s+)?/i, "")
      .replace(/^(?:can|could|would|will)\s+you\s+(?:please\s+)?/i, "")
      .replace(/^(?:help\s+me\s+(?:to\s+)?|(?:find|show|give|get|tell)\s+(?:me\s+)?)/i, "")
      .trim();
    if (next === s) break;
    s = next;
  }
  /* leading "from here, ..." sets the live origin and leaves the real ask */
  let from = "here";
  const livePrefix = /^from\s+(?:here|my\s+(?:current\s+|live\s+)?location|current\s+location|where\s+i\s+am)\b[\s,]*/i.exec(s);
  if (livePrefix) s = s.slice(livePrefix[0].length).trim();
  /* drop travel-direction qualifiers before the route word ("the west route") */
  s = s.replace(/^(?:the\s+)?(?:(?:best|fastest|quickest|shortest|nearest|west|east|north|south|driving|walking|cycling|road|google|map|live|good)\s+)+/i, "");

  const m =
    /^(?:directions?|routes?|way)\s+(?:from\s+(.+?)\s+)?to\s+(.+)$/i.exec(s) ||
    /^(?:take|drive|direct|guide|navigate|route|bring|lead)\s+(?:me\s+)?(?:from\s+(.+?)\s+)?(?:to\s+)?(.+)$/i.exec(s) ||
    /^(?:how\s+(?:do|can|could|would|should)\s+(?:i|we|you)|how\s+to)\s+(?:get|go|drive|walk|travel|come|reach|beach|bike|ride)\s+(?:from\s+(.+?)\s+)?(?:to\s+)?(.+)$/i.exec(s) ||
    /^from\s+(.+?)\s+(?:to|towards|for)\s+(.+)$/i.exec(s) ||
    (hasRouteIntent ? /^to\s+(.+)$/i.exec(s) : null);
  if (!m) return null;
  const rawFrom = m[1] ? m[1].trim() : "";
  if (rawFrom) {
    from = LIVE_ORIGIN.test(rawFrom) ? "here" : rawFrom.replace(/^(?:the|a|an)\s+/i, "").trim();
  }
  let to = m[2]
    .replace(/\s+(?:on|in)\s+(?:the\s+)?map\b.*$/i, " ")
    /* trailing "to my location" / "from my location" refers to the live point */
    .replace(/\s+(?:to|from)\s+(?:my|the\s+user'?s?)?\s*(?:current\s+|live\s+)?(?:location|position|place|address|me|myself|here)\b.*$/i, " ")
    .replace(/^(?:the|a|an)\s+/i, "")
    .replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  /* "from X to my location": same road between live position and X */
  if (!to && m[2] && LIVE_ORIGIN.test(m[2].trim()) && from !== "here") {
    to = from;
    from = "here";
  }
  if (!to || to.length < 2) return null;
  if (/^(?:here|my location|my current location|where i am|me|what|which)$/i.test(to)) return null;
  if (/^(?:what|which)\s+(?:location|place|address)$/i.test(to)) return null;
  if (/^(?:see|go|come|drive|walk|travel|reach|beach|get|now|please|there)$/i.test(to)) return null;
  return { from, to };
}

export function parseRoutePhrase(raw: string): string | null {
  return parseRouteRequest(raw)?.to ?? null;
}

/* "where am I", "locate me", "show me on the map", "show my location" ->
   asks for the user's own live position, never a place named "me". */
export function isSelfLocateRequest(raw: string): boolean {
  const t = String(raw ?? "")
    .toLowerCase()
    .replace(/[?.!,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return false;
  if (/我在哪|我的位置|定位我|显示我的位置/.test(t)) return true;
  if (/\bwhere am i\b/.test(t)) return true;
  /* "direct me to what location?" asks where the user is, not a place */
  if (/^(?:(?:can|could|would|will)\s+you\s+)?(?:direct|take|guide|bring|show|tell)\s+me\s+to\s+(?:what|which)\s+(?:location|place|address)\b/.test(t)) {
    return true;
  }
  /* explicit travel/route requests are never "where am I" */
  if (
    /\b(?:directions?|routes?|way|navigat(?:e|ion))\b/.test(t) ||
    /\bfrom\s+.+\s+to\s+.+/.test(t) ||
    /\b(?:take|drive|bring|guide|direct)\s+me\s+to\b/.test(t)
  ) {
    return false;
  }
  /* "<verb> me ..." is only self-location when nothing else is the object:
     "show me on the map" yes, "show me Marina Beach on the map" no */
  const meVerb = /\b(?:show|locate|find|mark|pin|put|place|track|display|see|open)\s+(?:me|myself)\b(.*)$/.exec(t);
  if (meVerb) {
    const rest = meVerb[1]
      .replace(/\b(?:on\s+(?:the\s+)?map|in\s+(?:one|a|the)?\s*map|please|now|here|right\s+now|where\s+i\s+am|my\s+(?:current\s+)?(?:location|position|address))\b/g, "")
      .replace(/[^a-z]+/g, "");
    if (!rest) return true;
  }
  if (/\b(?:show|locate|find|mark|pin|put|place|track|display|see|open)\s+(?:my\s+(?:current\s+)?(?:location|position|place|address)|where\s+i\s+am)\b/.test(t)) return true;
  if (/\b(?:what(?:'s| is)?|where(?:'s| is)?)\s+my\s+(?:current\s+)?(?:location|position|address)\b/.test(t)) return true;
  if (/\b(?:my|current)\s+(?:location|position)(?:\s+(?:on\s+(?:the\s+)?map|please))?$/.test(t)) return true;
  return false;
}

/* Direct locate commands ("locate X", "where is X", "show X on the map",
   "I'm in X") -> the place query, without waiting for an LLM. */
export function parseLocatePhrase(raw: string): string | null {
  const t = String(raw ?? "").trim();
  if (!t || /[\u4e00-\u9fa5]/.test(t)) return null;
  if (isSelfLocateRequest(t)) return null;
  const m =
    /^(?:locate|pin|mark|put)\s+(.+?)(?:\s+(?:on|in)\s+(?:the\s+)?map)?[.!?]*$/i.exec(t) ||
    /^(?:show(?:\s+me)?|find|search)\s+(.+?)\s+(?:on|in)\s+(?:the\s+)?map[.!?]*$/i.exec(t) ||
    /^where(?:'s|\s+is|\s+are)\s+(.+?)(?:\s+located)?[?]?$/i.exec(t) ||
    /^(?:my location is|i(?:'m| am)\s+(?:at|in|near)|we(?:'re| are)\s+(?:at|in|near))\s+(.+?)[.!?]*$/i.exec(t);
  if (!m) return null;
  const q = m[1]
    .replace(/\b(?:on the map|on map|please|for me)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (q.length < 2 || /^(?:it|that|this|there|me|my location|where i am)$/i.test(q)) return null;
  return q;
}

/* Queue commands ("add X to the queue", "play X next", "queue X") -> song query.
   Only named tracks match; bare "next song" falls through to the AI. */
export function parseQueuePhrase(raw: string): string | null {
  const t = String(raw ?? "")
    .trim()
    .replace(/^(?:please|hey\s+rooki|rooki|can\s+you|could\s+you|would\s+you)[,\s]+/i, "")
    .replace(/^also\s+/i, "")
    .replace(/[.!?。！？]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  if (/[\u4e00-\u9fa5]/.test(t)) {
    const zh =
      /^(?:把|将)?(.+?)(?:加入|加到|添加到|放进|放到)(?:播放)?(?:队列|列表|歌单)$/.exec(t) ||
      /^(?:下一首|接下来)(?:播放|放)\s*(.+)$/.exec(t) ||
      /^(?:排队|点播)\s*(.+)$/.exec(t);
    if (!zh) return null;
    const qz = zh[1].trim();
    return qz.length >= 2 ? qz : null;
  }
  const m =
    /^(?:add|put|queue|append)\s+(.+?)\s+(?:to|in|into|on|onto)\s+(?:the\s+)?(?:queue|playlist|up\s*next)$/i.exec(t) ||
    /^(?:add|put|queue)\s+(.+?)\s+(?:to\s+play\s+next|next|after\s+this(?:\s+(?:song|track|one))?)$/i.exec(t) ||
    /^(?:play|add|put|queue)\s+(.+?)\s+(?:next|after\s+this(?:\s+(?:song|track|one))?|after\s+the\s+current(?:\s+(?:song|track|one))?)$/i.exec(t) ||
    /^queue\s+(?:up\s+)?(.+)$/i.exec(t);
  if (!m) return null;
  const q = m[1]
    .replace(/^(?:the|a|an)\s+/i, "")
    .replace(/^next\s+(?:song|track)\s*:?\s*/i, "")
    .trim();
  if (q.length < 2) return null;
  if (/^(?:it|this|that|the next song|next song|next track|the next track|next)$/i.test(q)) return null;
  return q;
}

/* "change the song to X" / "play X instead" / "换一首 X" -> replacement track.
   Bare "next/skip/change the song" returns null so transport still handles it. */
export function parseChangeSongPhrase(raw: string): string | null {
  const t = String(raw ?? "")
    .trim()
    .replace(/^(?:please|hey\s+rooki|rooki|can\s+you|could\s+you|would\s+you)[,\s]+/i, "")
    .replace(/[.!?。！？]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  if (/[\u4e00-\u9fa5]/.test(t)) {
    if (/^(?:换一首|换首歌|换歌|切歌|下一首|下一曲)(?:歌|歌曲)?$/.test(t)) return null;
    const zh = /^(?:换|切换|改)(?:成|到|为|一首|首歌|首)\s*(.+)$/.exec(t);
    if (!zh) return null;
    const qz = zh[1].trim();
    if (qz.length < 2 || /^(?:歌|歌曲|一首歌|首歌)$/.test(qz)) return null;
    return qz;
  }
  const m =
    /^(?:change|switch|replace)\s+(?:the\s+|this\s+|a\s+)?(?:song|track|music|video|one)\s+(?:to|with|for)\s+(.+)$/i.exec(t) ||
    /^(?:play|put\s+on)\s+(.+?)\s+instead(?:\s+of\s+(?:this|that|the\s+current)(?:\s+(?:song|track|one))?)?$/i.exec(t);
  if (!m) return null;
  const q = m[1].trim();
  return q.length >= 2 ? q : null;
}

export function needsResearchReply(lang: Lang): string {
  return lang === "en"
    ? "I don't have that on hand yet. Want me to look it up?"
    : "我手头还没有这个。要我去查一下吗？";
}
