/* Goal-driven computer use + drawing + ordering (inspired by Freefall's
   observe/decide/act/verify loop and Opensky's confirmation/outcome guard).
   Small on purpose: one model decision per step, fresh screen proof, and a
   hard confirmation gate before purchase-like or destructive actions. */

import { llmJson, type Settings } from "./memory";
import type { ImageRef } from "./research";
import { editDistance } from "./typo";
import { LoopGuard, isPollingToolName } from "./loopGuard";

export type GoalKind = "computer" | "draw" | "order";

/* hard ceiling per task; high enough for real multi-app chores, still bounded if the model loops */
export const DEFAULT_GOAL_MAX_STEPS = 40;

export interface GoalObservation {
  activeWindow: string;
  text: string;
  elements: { name?: string; type?: string; x?: number; y?: number }[];
}

export interface GoalAction {
  tool: string;
  args: Record<string, unknown>;
}

export interface GoalStep {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  note: string;
  seen: boolean;
}

export interface GoalPending {
  action: GoalAction;
  reason: string;
}

export interface GoalQuestion {
  question: string;
  options: string[];
  /* free-form guidance expected (bot got stuck) - any non-cancel reply resumes */
  openEnded?: boolean;
}

export interface GoalSeriesDone {
  task: string;
  ok: boolean;
  note: string;
}

export interface GoalSeries {
  tasks: string[];
  current: number;
  completed: GoalSeriesDone[];
  /* index into session.history where the current task began */
  taskStart?: number;
}

export interface GoalTaskContext {
  index: number;
  total: number;
  text: string;
  completed: GoalSeriesDone[];
  remaining: string[];
  linkedToPrevious: boolean;
}

export interface GoalSession {
  goal: string;
  kind: GoalKind;
  history: GoalStep[];
  pending: GoalPending | null;
  asked?: GoalQuestion | null;
  cancelled: boolean;
  series?: GoalSeries;
  /* when this task (including its series) began - used to prove a fresh download */
  startedAt?: number;
  /* internal: lets a stop request interrupt an in-flight await */
  cancelWaiters?: Set<() => void>;
}

export type GoalDecision =
  | { type: "act"; action: GoalAction }
  | { type: "done"; summary: string; evidence: string }
  | { type: "ask"; question: string; options: string[] }
  | { type: "fail"; reason: string };

export interface GoalIO {
  observe: () => Promise<GoalObservation>;
  act: (action: GoalAction) => Promise<{ ok: boolean; summary?: string; error?: string }>;
  decide: (ctx: {
    goal: string;
    kind: GoalKind;
    obs: GoalObservation;
    history: GoalStep[];
    choice?: string;
    task?: GoalTaskContext;
  }) => Promise<GoalDecision>;
  onEvent?: (text: string) => void;
  maxSteps?: number;
}

export type GoalOutcome =
  | { status: "done"; summary: string; steps: number }
  | { status: "needs-confirm"; action: GoalAction; reason: string }
  | { status: "needs-input"; question: string; options: string[]; steps: number }
  | { status: "cancelled"; summary: string; steps: number }
  | { status: "failed"; summary: string; steps: number; question?: string }
  | { status: "stopped"; summary: string; steps: number; question?: string };

const activeGoals = new Set<GoalSession>();

export function cancelGoal(session: GoalSession): void {
  session.cancelled = true;
  session.pending = null;
  session.cancelWaiters?.forEach((wake) => wake());
}

/* stop button: cancel every goal currently executing (App fast path or computer.use) */
export function cancelActiveGoal(): boolean {
  let any = false;
  for (const s of activeGoals) {
    cancelGoal(s);
    any = true;
  }
  return any;
}

/* ---- remembered task state: lets a follow-up turn continue the same task ---- */
export interface RememberedGoal {
  goal: string;
  kind: GoalKind;
  history: GoalStep[];
  pending: GoalPending | null;
  asked?: GoalQuestion | null;
  series?: GoalSeries;
  startedAt?: number;
  status: string;
  ts: number;
}

const GOAL_STATE_KEY = "rooki.goalstate.v1";
export const GOAL_STATE_TTL = 30 * 60 * 1000;

export function rememberGoalState(session: GoalSession, status: string): void {
  try {
    const kept = session.history.slice(-16);
    const dropped = session.history.length - kept.length;
    const snap: RememberedGoal = {
      goal: session.goal,
      kind: session.kind,
      history: kept,
      pending: session.pending,
      asked: session.asked ?? null,
      series: session.series
        ? {
            tasks: [...session.series.tasks],
            current: session.series.current,
            completed: session.series.completed.map((c) => ({ ...c })),
            taskStart: Math.max(0, (session.series.taskStart ?? 0) - dropped),
          }
        : undefined,
      startedAt: session.startedAt,
      status,
      ts: Date.now(),
    };
    localStorage.setItem(GOAL_STATE_KEY, JSON.stringify(snap));
  } catch {
    /* no storage available */
  }
}

export function recallGoalState(): RememberedGoal | null {
  try {
    const raw = localStorage.getItem(GOAL_STATE_KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw) as RememberedGoal;
    if (!snap || !snap.goal || !Array.isArray(snap.history)) return null;
    if (Date.now() - snap.ts > GOAL_STATE_TTL) return null;
    return snap;
  } catch {
    return null;
  }
}

export function clearGoalState(): void {
  try {
    localStorage.removeItem(GOAL_STATE_KEY);
  } catch {
    /* no storage available */
  }
}

/* wording that continues or advances an already-running task */
const CONTINUE_RE =
  /\b(?:continue|continuing|resume|keep\s+going|next(?:\s+step)?|then|after\s+that|also|and\s+(?:now|then|also)|go\s+back|back\s+to|again|one\s+more|first\s+one|second\s+one|third\s+one|that\s+one|do\s+it|download\s+it\s+now|finish\s+(?:it|the\s+task)|now\s+(?:click|open|type|select|press|scroll|choose|pick|add|fill|go|check|play|search|remove|close|download|share|save|send|wait))\b/i;

export function isContinuationText(raw: string): boolean {
  return CONTINUE_RE.test(String(raw ?? ""));
}

const ANSWER_CMD_RE =
  /^(?:open|launch|start|close|go|navigate|click|type|search|play|write|save|press|scroll|download|upload|create|delete|remove|turn|set|run|use|take|find|show|locate|book|order|buy|call|email|message|make|put)\b/i;

/* Is this message an answer to the task's own pending question (e.g. "Amma",
   "option A", "share it to Amma" including STT typos), or a fresh command? */
export function isTaskAnswer(raw: string, asked: GoalQuestion | null | undefined): boolean {
  if (!asked) return false;
  const t = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[.!?,]+$/g, "")
    .replace(/\s+/g, " ");
  if (!t || t.length > (asked.openEnded ? 240 : 90)) return false;
  if (asked.openEnded) return true;
  const words = t.split(" ");
  const opts = (asked.options ?? []).map((o) => String(o).trim().toLowerCase()).filter(Boolean);
  for (let i = 0; i < opts.length; i++) {
    const o = opts[i];
    const letter = String.fromCharCode(97 + i);
    if (words.length <= 3 && new RegExp(`^(?:option\\s+|choice\\s+)?${letter}(?:\\b|[.)])`).test(t)) return true;
    const first = o.split(/\s+/)[0] ?? o;
    if (t === o || t.includes(o) || (o.length >= 3 && t.includes(o.split(/\s+/)[0] ?? o))) return true;
    if (first.length >= 3 && words.some((w) => w.length >= 3 && w !== first && editDistance(w, first) <= 1)) return true;
  }
  /* a short non-imperative reply right after the question is an answer */
  if (words.length <= 5 && !ANSWER_CMD_RE.test(t)) return true;
  return false;
}

/* Previous computer task state is only relevant to the current message when
   the user is continuing, answering, confirming or cancelling it - never as
   background for a fresh unrelated request from a new chat. */
function questionsEquivalent(a: string, b: string): boolean {
  const clean = (s: string) =>
    String(s ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const na = clean(a);
  const nb = clean(b);
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  const wa = na.split(" ").filter((w) => w.length > 3);
  const wb = nb.split(" ").filter((w) => w.length > 3);
  if (!wa.length || !wb.length) return false;
  const overlap = wa.filter((w) => wb.includes(w) || wb.some((x) => editDistance(w, x) <= 1)).length;
  return overlap / Math.max(wa.length, wb.length) >= 0.6;
}

function askedSameThingAgain(prev: string[], question: string, options: string[], answer: string): boolean {
  if (prev.some((p) => questionsEquivalent(p, question))) return true;
  const skip = new Set([
    "which", "what", "the", "chat", "contact", "named", "should", "open", "select", "search",
    "share", "with", "send", "want", "use", "please", "option", "choose", "image", "file",
  ]);
  const toks = (s: string) => norm(s).split(" ").filter((w) => w.length >= 4 && !skip.has(w));
  const ans = toks(answer);
  if (!ans.length) return false;
  const hay = new Set([...toks(question), ...options.flatMap((o) => toks(o))]);
  return ans.some((w) => hay.has(w) || [...hay].some((h) => editDistance(w, h) <= 1));
}

export function relevantGoalStateContext(raw: string): string {
  const snap = recallGoalState();
  if (!snap) return "";
  const text = String(raw ?? "");
  if (isContinuationText(text)) return goalStateContext();
  if (snap.asked && isTaskAnswer(text, snap.asked)) return goalStateContext();
  if (snap.pending && (isGoalConfirm(text) || isGoalCancel(text))) return goalStateContext();
  return "";
}

/* compact task record for the brain prompt */
export function goalStateContext(): string {
  const snap = recallGoalState();
  if (!snap) return "";
  const steps = snap.history
    .filter((s) => s.tool !== "__done_claim__")
    .slice(-8)
    .map((s) => {
      const args = s.args && Object.keys(s.args).length ? " " + JSON.stringify(s.args).slice(0, 90) : "";
      return `${s.tool}${args}${s.ok ? "" : " (failed)"}`;
    });
  const pending = snap.pending
    ? `; awaiting your confirmation: ${snap.pending.action.tool} ${JSON.stringify(snap.pending.action.args).slice(0, 80)} (${snap.pending.reason})`
    : "";
  const asked = snap.asked
    ? `; waiting for the user's choice: "${snap.asked.question}"${snap.asked.options.length ? ` [${snap.asked.options.join(" | ")}]` : ""}`
    : "";
  const series =
    snap.series && snap.series.tasks.length > 1
      ? `; series part ${Math.min(snap.series.current + 1, snap.series.tasks.length)}/${snap.series.tasks.length}: ${snap.series.tasks[snap.series.current] ?? "all parts done"}`
      : "";
  return `Previous computer task: "${snap.goal}" - status: ${snap.status}${series}${snap.history.length ? `; steps done: ${steps.join("; ")}` : ""}${pending}${asked}`;
}

const ACTION_VERB =
  "(?:then\\s+)?(?:open|launch|start|close|type|press|click|go|navigate|search|play|watch|write|save|copy|paste|select|scroll|download|upload|send|share|create|delete|remove|turn|set|wait|drag|fill|choose|pick|add|visit|enter|login|log|check|find|show|locate|book|order|call|message|email|take|move|run|use|make|put|prompt|ask|tell)";

/* A series of tasks given in one request ("open chrome and go to youtube,
   then search X") split into ordered, separately verified steps. */
export function splitTaskSeries(goal: string): string[] {
  let s = String(goal ?? "")
    .trim()
    .replace(/^(?:please|hey\s+rooki|rooki|ok(?:ay)?)[,\s]+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return [];
  const numbered = s
    .split(/\s*(?:^|\s)\(?\d+[.)]\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (numbered.length >= 2) return numbered.slice(0, 8);
  const chunks = s
    .split(/\s*(?:;|\s+and\s+then\b|\s+then\b|\s+after\s+that\b|\s+afterwards?\b|\s+-+\s*next:\s*|\s+and\s+also\b)\s*/i)
    .map((x) => x.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const chunk of chunks) {
    /* split "A and <action verb> B" only when A is a real clause, not a bare verb */
    const conj = new RegExp(`\\s+and\\s+(?=${ACTION_VERB}\\b)`, "i");
    let rest = chunk;
    let guard = 0;
    while (guard++ < 8) {
      const m = conj.exec(rest);
      if (!m) break;
      const left = rest.slice(0, m.index).trim();
      if (left.split(/\s+/).length < 2) break;
      out.push(left);
      rest = rest.slice(m.index + m[0].length).trim();
    }
    if (rest) out.push(rest);
  }
  const comma = new RegExp(`,\\s*(?=${ACTION_VERB}\\b)`, "i");
  const final: string[] = [];
  for (const p of out) {
    for (const x of p.split(comma)) {
      const t = x.trim().replace(/^[,;]\s*|\s*[,;]$/g, "");
      if (t) final.push(t);
    }
  }
  return final.slice(0, 8);
}

const TASK_LINK =
  /\b(?:it|its|that|this|there|them|those|these|same|again|page|site|result|results|tab|window|field|box|button|link|video|song|list|one|option|previous|above)\b/i;
const LINK_STOP = new Set([
  "the", "and", "then", "to", "in", "on", "for", "with", "open", "go", "type", "click", "search",
  "play", "write", "press", "close", "show", "a", "an", "of", "my", "me", "it", "that", "this",
]);

/* Does task B continue from task A's screen/state (pronoun or shared subject)?
   Related tasks are wired to the current screen; unrelated ones start fresh. */
export function tasksLinked(previous: string, next: string): boolean {
  const p = String(previous ?? "").trim();
  const n = String(next ?? "").trim();
  if (!p || !n) return false;
  if (TASK_LINK.test(n)) return true;
  /* result-consuming actions continue from the previous part's output */
  if (/^(?:download|save|share|send|upload|export|copy|wait|scroll|zoom|play|watch|print|rename|move)\b/i.test(n)) return true;
  /* a follow-up action on the app/page the previous part just opened */
  if (
    /^(?:go\s+to|navigate|visit|search|type|press|click|scroll|play|select|choose|fill|enter|pick|add|watch|find|prompt|ask|tell)\b/i.test(n) &&
    /^(?:open|launch|start|focus|go\s+to|navigate|visit|browser\s*\.\s*navigate|prompt|ask|tell|type|write|create|search)\b/i.test(p)
  ) {
    return true;
  }
  const pt = new Set(norm(p).split(" ").filter((w) => w.length >= 3 && !LINK_STOP.has(w)));
  return norm(n)
    .split(" ")
    .some((w) => w.length >= 3 && !LINK_STOP.has(w) && pt.has(w));
}

export function initGoalSeries(goal: string): GoalSeries | undefined {
  const tasks = splitTaskSeries(goal);
  return tasks.length >= 2 ? { tasks, current: 0, completed: [], taskStart: 0 } : undefined;
}

export function seriesTaskContext(series: GoalSeries): GoalTaskContext {
  const index = Math.max(0, Math.min(series.current, series.tasks.length - 1));
  const prev = series.completed[series.completed.length - 1];
  return {
    index,
    total: series.tasks.length,
    text: series.tasks[index] ?? "",
    completed: series.completed.map((c) => ({ ...c })),
    remaining: series.tasks.slice(index + 1),
    linkedToPrevious: !!prev && tasksLinked(prev.task, series.tasks[index] ?? ""),
  };
}

export function parseGoalCommand(raw: string): { kind: GoalKind; goal: string } | null {
  const s = String(raw ?? "")
    .trim()
    .replace(/^(?:please|hey\s+rooki|rooki|ok(?:ay)?\s+rooki)[,\s]+/i, "")
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return null;

  const draw = /^(?:draw|paint|sketch)(?:\s+(?:me|us))?(?:\s+(?:a|an|the))?\s+(.+)$/i.exec(s);
  if (draw) {
    const subject = draw[1].trim();
    if (subject && !/^(?:it|that|this|something)$/i.test(subject)) return { kind: "draw", goal: subject };
  }

  const order = /^(?:order|buy|purchase)\s+(?!of\b)(.+)$/i.exec(s);
  if (order) {
    const what = order[1].trim();
    if (what) return { kind: "order", goal: s };
  }

  const explicit =
    /^(?:goal|do this|complete this|carry this out|carry out|automate|take care of|use (?:the )?computer to)[:\s]+(.+)$/i.exec(s);
  if (explicit) {
    const inner = explicit[1].trim();
    if (inner) {
      const nested = parseGoalCommand(inner);
      return nested ?? { kind: "computer", goal: inner };
    }
  }

  const zhDraw = /^\u753b(?:\u4e00\u4e2a|\u4e00\u5e45|\u4e00\u5f20)?\s*(.+)$/.exec(s);
  if (zhDraw && zhDraw[1].trim()) return { kind: "draw", goal: zhDraw[1].trim() };
  const zhOrder = /^(?:\u8ba2\u8d2d|\u4e0b\u5355|\u4e70)\s*(.+)$/.exec(s);
  if (zhOrder && zhOrder[1].trim()) return { kind: "order", goal: s };
  const zhGoal = /^(?:\u76ee\u6807|(?:\u6267\u884c)?\u4efb\u52a1)[:\uff1a\s]*(.+)$/.exec(s);
  if (zhGoal && zhGoal[1].trim()) return { kind: "computer", goal: zhGoal[1].trim() };

  return null;
}

export function isGoalConfirm(raw: string): boolean {
  return /^(?:yes|yeah|yep|confirm|confirmed|go ahead|go|do it|proceed|continue|ok(?:ay)?|sure)\b|^(?:\u786e\u8ba4|\u7ee7\u7eed|\u597d\u7684?|\u6267\u884c)/i.test(
    String(raw ?? "").trim()
  );
}

export function isGoalCancel(raw: string): boolean {
  return /^(?:no|nope|cancel|stop|abort|don'?t|never\s*mind)\b|^(?:\u4e0d|\u53d6\u6d88|\u505c\u6b62)/i.test(
    String(raw ?? "").trim()
  );
}

const PURCHASE =
  /\b(?:place\s+(?:your\s+)?order|buy\s+now|complete\s+(?:order|purchase|checkout)|pay\s+now|proceed\s+to\s+(?:pay|payment|checkout)|confirm\s+(?:purchase|order|payment)|submit\s+(?:order|payment|purchase)|purchase\s+now|checkout|check\s*out|pay)\b/i;
const DESTRUCTIVE =
  /\b(?:delete\s+(?:file|folder|account|everything)|format\s+(?:disk|drive)|erase\s+(?:disk|drive)|uninstall|factory\s+reset|shut\s*down|restart\s+(?:computer|pc|now)|empty\s+recycle)\b/i;
const CONFIRM_TOOLS = new Set(["files.delete", "app.close"]);

/* Returns a short human reason when this action must wait for the user. */
export function riskyAction(action: GoalAction): string | null {
  if (CONFIRM_TOOLS.has(action.tool)) return `${action.tool} needs your approval`;
  if (action.tool === "cursor.click") {
    const label = String(
      action.args.name ?? action.args.text ?? action.args.label ?? action.args.target ?? ""
    ).trim();
    if (label && PURCHASE.test(label)) return `click "${label}" (purchase/payment action)`;
    if (label && DESTRUCTIVE.test(label)) return `click "${label}" (destructive action)`;
  }
  if (action.tool === "keyboard.type") {
    const text = String(action.args.text ?? action.args.value ?? action.args.content ?? "");
    if (PURCHASE.test(text)) return "typing a purchase/payment confirmation";
    if (DESTRUCTIVE.test(text)) return "typing a destructive command";
  }
  return null;
}

function norm(s: string): string {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const EVIDENCE_FILLER = new Set([
  "the", "a", "an", "to", "on", "in", "of", "and", "or", "is", "are", "was", "were",
  "it", "this", "that", "with", "for", "at", "by", "from", "as", "be", "been", "has",
  "have", "had", "will", "would", "can", "could", "should", "do", "does", "did", "i",
  "you", "we", "they", "my", "your", "our", "their", "me", "him", "her", "them", "its",
  "there", "here", "now", "then", "just", "ok", "okay", "yes", "no", "not", "so", "but",
  "if", "into", "about", "up", "out",
]);

function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++diff > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

export function observationContains(obs: GoalObservation, evidence: string): boolean {
  const needle = norm(evidence);
  if (needle.length < 2) return false;
  const hay = norm(
    [obs.activeWindow, obs.text, ...obs.elements.map((e) => String(e.name ?? ""))].join(" ")
  );
  if (!hay) return false;
  if (hay.includes(needle)) return true;
  const ntok = needle.split(" ").filter((t) => t.length >= 3 && !EVIDENCE_FILLER.has(t));
  if (!ntok.length) return false;
  const htok = hay.split(" ").filter(Boolean);
  const hset = new Set(htok);
  const hit = (t: string) =>
    hset.has(t) ||
    (t.length >= 4 && htok.some((h) => h.length >= 3 && (h.includes(t) || t.includes(h)))) ||
    (t.length >= 5 && htok.some((h) => h.length >= 4 && withinOneEdit(t, h)));
  let found = 0;
  for (const t of ntok) if (hit(t)) found++;
  if (ntok.length === 1) return found === 1 && ntok[0].length >= 4;
  return found >= Math.max(2, Math.ceil(ntok.length * 0.7));
}

/* tools whose success is proven by their own result, not by a changed screen */
const NON_SCREEN_TOOL = /^(?:wait|files\.(?:list|search|recent)|whatsapp\.send)$/;

export function observationSignature(obs: GoalObservation): string {
  const els = obs.elements
    .slice(0, 80)
    .map((e) => `${e.name ?? ""}@${e.x ?? ""},${e.y ?? ""}`)
    .join("|");
  return `${obs.activeWindow}\n${obs.text.slice(0, 900)}\n${els}`;
}

export function formatObservation(obs: GoalObservation): string {
  const seen = new Set<string>();
  const els: string[] = [];
  for (const e of obs.elements) {
    const name = String(e.name ?? "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const pos = typeof e.x === "number" && typeof e.y === "number" ? ` @${e.x},${e.y}` : "";
    els.push(`${name.slice(0, 70)}${e.type ? ` [${e.type}]` : ""}${pos}`);
    if (els.length >= 55) break;
  }
  return [
    `Active window: ${obs.activeWindow || "unknown"}`,
    `Visible text/controls: ${els.join(" ; ") || obs.text.slice(0, 1200) || "none"}`,
    obs.text && els.length ? `Screen text: ${obs.text.slice(0, 1000)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function historyText(history: GoalStep[]): string {
  if (!history.length) return "none";
  return history
    .slice(-8)
    .map((s, i) => {
      const args = JSON.stringify(s.args).slice(0, 140);
      const outcome = s.ok ? (s.note || (s.seen ? "ok, screen changed" : "ok, no visible change")) : `failed: ${s.note}`;
      return `${i + 1}. ${s.tool} ${args} -> ${outcome}`;
    })
    .join("\n");
}

/* -------- iterative observe -> decide -> guard -> act -> verify loop -------- */

const GOAL_CANCELLED = Symbol("goal-cancelled");

export async function runGoal(
  session: GoalSession,
  io: GoalIO,
  opts: { confirmPending?: boolean; answer?: string } = {}
): Promise<GoalOutcome> {
  const waits = new Set<() => void>();
  session.cancelWaiters = waits;
  activeGoals.add(session);
  let wake!: () => void;
  const cancelSignal = new Promise<typeof GOAL_CANCELLED>((resolve) => {
    wake = () => resolve(GOAL_CANCELLED);
    waits.add(wake);
  });
  if (session.cancelled) wake();
  try {
    return await runGoalLoop(session, io, opts, cancelSignal);
  } finally {
    activeGoals.delete(session);
    waits.clear();
    if (session.cancelWaiters === waits) delete session.cancelWaiters;
  }
}

async function runGoalLoop(
  session: GoalSession,
  io: GoalIO,
  opts: { confirmPending?: boolean; answer?: string },
  cancelSignal: Promise<typeof GOAL_CANCELLED>
): Promise<GoalOutcome> {
  const raceCancel = <T>(p: Promise<T>): Promise<T | typeof GOAL_CANCELLED> =>
    Promise.race([p, cancelSignal]);
  const stopped = (): GoalOutcome => ({ status: "cancelled", summary: "Stopped.", steps: session.history.length });
  const maxSteps = Math.max(1, io.maxSteps ?? DEFAULT_GOAL_MAX_STEPS);
  const emit = (t: string) => io.onEvent?.(t);
  const guard = new LoopGuard({ isPollingTool: isPollingToolName });

  /* the user's reply to the task's own question becomes the decision context */
  let choice: string | undefined;
  let lastAnswer = "";
  const answeredQuestions: string[] = [];
  if (opts.answer !== undefined && opts.answer.trim()) {
    const answered = opts.answer.trim().slice(0, 240);
    lastAnswer = answered;
    if (session.asked) answeredQuestions.push(session.asked.question);
    choice = session.asked
      ? `${session.asked.question}${session.asked.options.length ? ` [${session.asked.options.join(" | ")}]` : ""} -> user answered: ${answered}`
      : `user added: ${answered}`;
    session.asked = null;
  }
  let repeatAskRetries = 0;

  if (session.pending && !opts.confirmPending) {
    return { status: "needs-confirm", action: session.pending.action, reason: session.pending.reason };
  }
  if (session.pending && opts.confirmPending) {
    const pending = session.pending;
    session.pending = null;
    emit(`Approved: ${pending.action.tool}`);
    const before = await io.observe();
    const res = await io.act(pending.action);
    const after = await io.observe();
    session.history.push({
      tool: pending.action.tool,
      args: pending.action.args,
      ok: res.ok,
      note: String(res.summary ?? res.error ?? "").slice(0, 220),
      seen: NON_SCREEN_TOOL.test(pending.action.tool) ? res.ok : observationSignature(before) !== observationSignature(after),
    });
    if (session.cancelled) return { status: "cancelled", summary: "Stopped.", steps: session.history.length };
  }

  /* re-read the screen and ask the AI again when it returns an unusable
     decision - bounded so a broken model can never loop forever */
  let decideRetries = 0;
  let stagnant = 0;
  let emptyObs = 0;
  const series = session.series;
  let taskStart = series?.taskStart ?? 0;
  const actionCount = () => session.history.filter((s) => s.tool !== "__done_claim__").length;
  const currentTask = () => (series ? series.tasks[series.current] ?? session.goal : session.goal);
  /* stuck: ask the user for guidance instead of a blind retry loop */
  const stuck = async (
    reason: string,
    status: "failed" | "stopped" = "failed",
    summary?: string
  ): Promise<GoalOutcome> => {
    const question = `I got stuck: ${reason}. Tell me what to do next and I'll continue.`;
    session.asked = { question, options: [], openEnded: true };
    return { status, summary: summary ?? reason, steps: session.history.length, question };
  };
  const taskFailed = (reason: string, status: "failed" | "stopped" = "failed"): Promise<GoalOutcome> => {
    const part = series ? `part ${series.current + 1}/${series.tasks.length} ("${currentTask()}") ` : "";
    const done = series?.completed.length
      ? ` Completed before that: ${series.completed.map((c, i) => `${i + 1}) ${c.task}`).join(", ")}.`
      : "";
    const summary = `${part ? `The task series stopped: ${part}${reason}` : reason}.${done}`;
    const qReason = series ? `part ${series.current + 1}/${series.tasks.length} (${currentTask()}) - ${reason}` : reason;
    return stuck(qReason, status, summary);
  };
  const perTaskCap = series ? Math.min(maxSteps, 16) : maxSteps;
  while (actionCount() < maxSteps) {
    if (session.cancelled) {
      return { status: "cancelled", summary: "Stopped.", steps: session.history.length };
    }
    const cur = currentTask();
    const taskHistory = series ? session.history.slice(taskStart) : session.history;
    if (series) {
      const taskSteps = taskHistory.filter((s) => s.tool !== "__done_claim__").length;
      if (taskSteps >= perTaskCap) {
        return taskFailed(`did not finish after ${taskSteps} steps, so I stopped instead of looping`);
      }
    }
    let obsR = await raceCancel(io.observe());
    if (obsR === GOAL_CANCELLED) return stopped();
    let obs = obsR;
    /* an empty read can be a transient screen/UIA hiccup - retry before giving up */
    for (let tries = 0; !obs.activeWindow && !obs.text && !obs.elements.length && tries < 2; tries++) {
      await new Promise((res) => setTimeout(res, 500));
      if (session.cancelled) return stopped();
      obsR = await raceCancel(io.observe());
      if (obsR === GOAL_CANCELLED) return stopped();
      obs = obsR;
    }
    if (obs.activeWindow || obs.text || obs.elements.length) {
      emptyObs = 0;
    } else {
      /* a blind screen can still start the task (app.open / browser.navigate) */
      if (emptyObs >= 1) {
        return stuck("I can't read the screen right now.");
      }
      emptyObs++;
    }
    if (session.cancelled) return stopped();

    const decideR = await raceCancel(
      io.decide({
        goal: cur,
        kind: session.kind,
        obs,
        history: taskHistory,
        choice,
        task: series ? seriesTaskContext(series) : undefined,
      })
    );
    if (decideR === GOAL_CANCELLED) return stopped();
    const decision = decideR;
    choice = undefined; /* only the first decision after the answer sees it */
    if (session.cancelled) return stopped();

    if (decision.type === "ask") {
      const repeated =
        answeredQuestions.length > 0 &&
        askedSameThingAgain(answeredQuestions, decision.question, decision.options, lastAnswer);
      if (repeated) {
        if (repeatAskRetries < 1) {
          repeatAskRetries++;
          choice = `You already asked this and the user answered: "${lastAnswer}". Do not ask it again - act on that answer now with one concrete action, or return done if it is already complete.`;
          emit("Using your answer.");
          continue;
        }
        const reason = `I kept asking the same question after you answered "${lastAnswer}", so I stopped instead of looping`;
        if (series) return taskFailed(reason);
        return stuck(reason);
      }
      session.asked = { question: decision.question, options: decision.options };
      return {
        status: "needs-input",
        question: decision.question,
        options: decision.options,
        steps: session.history.length,
      };
    }

    if (decision.type === "fail") {
      const retryable = /did not return a usable action|unsupported tool/i.test(decision.reason);
      if (retryable && decideRetries < 2) {
        decideRetries++;
        emit("Re-reading the screen for the AI…");
        continue; /* top of loop observes a fresh screen and asks the AI again */
      }
      if (series) return taskFailed(decision.reason || "the step could not be completed");
      return stuck(decision.reason || "the step could not be completed");
    }
    if (decision.type === "done") {
      const badClaims = taskHistory.filter((s) => s.tool === "__done_claim__").length;
      const rejectDone = (note: string, nudge: string): boolean => {
        if (badClaims >= 2) return false;
        session.history.push({
          tool: "__done_claim__",
          args: { evidence: decision.evidence },
          ok: false,
          note,
          seen: false,
        });
        choice = nudge;
        emit("Not done yet - that result isn't proven.");
        return true;
      };
      const stopForFalseDone = (): Promise<GoalOutcome> => {
        const reason = "kept claiming done without real proof, so I stopped instead of looping";
        return series ? taskFailed(reason) : stuck(reason);
      };
      /* a verified tool result (files.*, whatsapp.send) is real evidence too -
         not only text visible in the screen read */
      const provenByTool = taskHistory.some(
        (s) =>
          s.ok &&
          s.note &&
          observationContains({ activeWindow: "", text: s.note, elements: [] }, decision.evidence)
      );
      if (!observationContains(obs, decision.evidence) && !provenByTool) {
        const keptGoing = rejectDone(
          "claimed done, but that evidence is not visible on screen",
          "That result is not on screen or in any tool result. Check the current screen or use a tool to verify it before returning done."
        );
        if (!keptGoing) return stopForFalseDone();
        continue;
      }
      /* download claims need a fresh file check after the last click/typing action */
      if (/\b(?:download|downloaded)\b/i.test(cur)) {
        const lastScreenIdx = taskHistory.reduce((acc, s, i) => (NON_SCREEN_TOOL.test(s.tool) ? acc : i), -1);
        const verifiedFile = taskHistory.some(
          (s, i) =>
            s.ok &&
            i > lastScreenIdx &&
            /^(?:files\.(?:recent|list|search)|whatsapp\.send)$/.test(s.tool)
        );
        if (!verifiedFile) {
          const keptGoing = rejectDone(
            "claimed download done, but no file check confirmed a new file in Downloads",
            'The download is not confirmed yet. Call files.recent {path:"~/Downloads", days:1} (or files.list {path:"~/Downloads"}) to check the new file, then return done with its exact path in the summary.'
          );
          if (!keptGoing) return stopForFalseDone();
          continue;
        }
      }
      if (series) {
        const note = (decision.summary || `Done: ${cur}`).slice(0, 200);
        series.completed.push({ task: cur, ok: true, note });
        series.current += 1;
        decideRetries = 0;
        stagnant = 0;
        guard.reset();
        if (series.current < series.tasks.length) {
          series.taskStart = session.history.length;
          taskStart = series.taskStart;
          const next = series.tasks[series.current];
          emit(
            `Done: ${cur}. Next: ${next}${tasksLinked(cur, next) ? " (continuing on the current screen)" : ""}.`
          );
          continue;
        }
        const doneList = series.completed.map((c, i) => `${i + 1}) ${c.task} - ${c.note}`).join("; ");
        return {
          status: "done",
          summary: `Completed all ${series.completed.length} parts: ${doneList}`,
          steps: session.history.length,
        };
      }
      return {
        status: "done",
        summary: decision.summary || `Done: ${session.goal}`,
        steps: session.history.length,
      };
    }

    /* a weak model can repeat the same action that changed nothing: nudge it
       once, then stop instead of burning the whole step budget on a loop */
    const prev = taskHistory[taskHistory.length - 1];
    const actSig = decision.action.tool + ":" + JSON.stringify(decision.action.args ?? {});
    const sameNoChange = taskHistory.filter(
      (s) =>
        s.tool === decision.action.tool &&
        JSON.stringify(s.args ?? {}) === JSON.stringify(decision.action.args ?? {}) &&
        !s.seen
    ).length;
    if (sameNoChange >= 2) {
      const reason = "the same action kept making no visible change, so I stopped instead of looping";
      if (series) return taskFailed(reason);
      return stuck(reason);
    }
    const prevSig = prev ? prev.tool + ":" + JSON.stringify(prev.args ?? {}) : "";
    if (prev && !prev.seen && actSig === prevSig) {
      stagnant++;
      if (stagnant >= 2) {
        if (series) return taskFailed("the last action made no visible change and the AI kept repeating it");
        return stuck("the last action made no visible change and the AI kept repeating it");
      }
      choice = "The previous action produced no visible change on the screen. Do not repeat it; choose a different action or ask the user.";
      emit("That step changed nothing - trying a different action.");
      continue;
    }
    stagnant = 0;

    /* shared loop guard: warn on the first cycle, block on the second */
    const verdict = guard.checkCall(decision.action.tool, decision.action.args);
    if (verdict.blocked) {
      const reason = `the assistant kept repeating calls (${verdict.reason}) so I stopped instead of looping`;
      return series ? taskFailed(reason) : stuck(reason);
    }
    if (verdict.warned) {
      choice = `Loop guard warning: ${verdict.reason} Do not repeat this call; choose a different action.`;
      emit("That call is repeating - trying something else.");
    }

    const risk = riskyAction(decision.action);
    if (risk) {
      session.pending = { action: decision.action, reason: risk };
      return { status: "needs-confirm", action: decision.action, reason: risk };
    }

    const beforeSig = observationSignature(obs);
    const actR = await raceCancel(io.act(decision.action));
    if (actR === GOAL_CANCELLED) return stopped();
    const res = actR;
    const afterR = await raceCancel(io.observe());
    if (afterR === GOAL_CANCELLED) return stopped();
    const after = afterR;
    session.history.push({
      tool: decision.action.tool,
      args: decision.action.args,
      ok: res.ok,
      note: String(res.summary ?? res.error ?? "").slice(0, 220),
      seen: NON_SCREEN_TOOL.test(decision.action.tool) ? res.ok : beforeSig !== observationSignature(after),
    });
    if (session.cancelled) return stopped();
  }

  if (series) {
    return stuck(
      `I did not finish part ${series.current + 1}/${series.tasks.length} (${currentTask()}) after ${maxSteps} steps`,
      "stopped",
      `Stopped after ${maxSteps} steps while on part ${series.current + 1}/${series.tasks.length} ("${currentTask()}"); ${series.completed.length} part(s) already done.`
    );
  }
  return stuck(
    `I did not finish after ${maxSteps} steps`,
    "stopped",
    `Stopped after ${maxSteps} steps without finishing.`
  );
}

/* -------- model decision (compact prompt for small local models) -------- */

const ALLOWED_TOOLS = new Set([
  "app.list",
  "app.open",
  "app.focus",
  "browser.navigate",
  "wait",
  "files.recent",
  "files.list",
  "files.search",
  "whatsapp.send",
  "cursor.move",
  "cursor.click",
  "cursor.scroll",
  "keyboard.type",
  "keyboard.press",
]);

interface RawDecision {
  action?: { tool?: string; args?: Record<string, unknown>; name?: string };
  tool?: string;
  args?: Record<string, unknown>;
  done?: boolean;
  summary?: string;
  evidence?: string;
  ask?: string | { question?: string; options?: unknown };
  question?: string;
  options?: unknown;
  fail?: string;
}

export async function decideGoal(
  settings: Settings,
  goal: string,
  kind: GoalKind,
  obs: GoalObservation,
  history: GoalStep[],
  choice?: string,
  task?: GoalTaskContext
): Promise<GoalDecision> {
  const sys = `You control a Windows computer to finish one goal, one action per step. You see the live screen (active window + visible controls/text) and the steps already taken.

Tools:
- app.open {name}
- app.focus {name}
- app.list {}
- browser.navigate {url, browser?} (browser = chrome|brave|edge|firefox|opera|vivaldi|chromium; default chrome, use brave for music playback sites)
- wait {seconds} (1-15; wait for loading, generating, downloading or a slow screen to update)
- files.recent {path, days?} (recently modified files newest first; use path "~/Downloads" to see downloaded files)
- files.list {path} (list a folder; use path "~/Downloads")
- files.search {query, path?} (find files by name)
- whatsapp.send {contact, message?, file?} (send a WhatsApp message / share a file or image; write any message/caption yourself live from the request in natural character voice, never a canned default, unless the user dictated exact words; pass the exact file path from files.recent/files.list; file "downloaded" only resolves the newest recent file in Downloads; omit message and file to open the chat)
- cursor.click {name} (visible control text) or {x,y}
- cursor.move {x,y}
- cursor.scroll {direction:"up"|"down", amount:1-10}
- keyboard.type {text}
- keyboard.press {key} (enter, tab, esc, ctrl+l, ctrl+a, ...)

How to work:
1. Do only the current part. Use the visible controls/text and the previous steps; never redo what is already finished.
2. Progress/waiting: if the screen shows something in progress ("generating", "creating", "loading", "downloading", a percentage or spinner), NEVER ask the user whether to wait. Call wait {seconds:8} and read the screen again next step. Do not wait more than 3 times in a row without trying the next visible action. Ask the user ONLY for a genuine choice that only they can make (which product/account/option or a missing detail), never about waiting or anything visible on screen.
3. Downloading from a website/app: click the visible Download/Save button (if buttons only show on hover, move the cursor onto the image first, then click Download). A click is NOT proof of download: call files.recent {path:"~/Downloads", days:1} and confirm a NEW file with a fresh timestamp now exists. Only return done for a download part once that file is confirmed, and put its exact full path in the summary.
4. Finding a file: use files.recent {path:"~/Downloads", days:1} or files.list {path:"~/Downloads"} - never browse folders with clicks or keys. A successful files.* result is real evidence even though the screen does not change.
5. Sharing on WhatsApp: call whatsapp.send with the exact file path from files.recent/files.list. Never share a guessed, old or unconfirmed file. Use the contact name the user said; fix only obvious speech-to-text variants of an already-known contact (Umma/Ammar/Ammon/Amar -> Amma when Amma is the contact). whatsapp.send searches, opens and verifies the chat itself via window OCR - never click through WhatsApp manually; if it fails it lists the visible chats, so report that instead of claiming success.
6. Websites/apps: to open a site use browser.navigate with a full https:// url (or ctrl+l, type url, enter); default browser is chrome, and for music playback (songs, playlists, music services) pass browser:"brave"; to open an app use app.open with the real app name (fix misheard names like OpenCHAT GPT -> ChatGPT); to prompt a chat app type the prompt with keyboard.type and press enter. If the screen read shows nothing or no active window, app.open / app.focus / browser.navigate still work.
7. Never repeat an action that failed or made no visible change - choose a different action or approach.
8. Done: return done ONLY when the result is visible on screen or proven by a tool result; copy evidence exactly from visible text or the latest tool result. For files include the exact filename/path in the summary. For shopping, leave payment/order buttons to the user confirmation gate.
9. If an app/chat part is only to submit a prompt, return done as soon as the prompt is sent even if the result is still generating - the next part waits for it.

Task series: when the request is split into parts, do ONLY the current part shown below. As soon as the current part is performed, return {"done":true,...} with real evidence so the next part starts; do NOT start later parts and do NOT redo completed parts. If this part continues from the previous part, work on the current screen/app state instead of opening things again. Include exact file paths, filenames and contact names in your summary so later parts can reuse them.

Reply with ONE JSON object only:
{"action":{"tool":"cursor.click","args":{"name":"..."}}}
or {"ask":"which one should I pick?","options":["option A","option B"]}
or {"done":true,"summary":"short result","evidence":"exact text visible on screen or from the tool result"}
or {"fail":"short reason"}
When whatsapp.send succeeds, return done with evidence copied from its result (e.g. the contact name or "sent ... on WhatsApp").`;
  const taskBlock = task
    ? [
        `\nThis is part ${task.index + 1} of ${task.total} in a task series. Do ONLY this part now: ${task.text}`,
        task.completed.length
          ? `Already done: ${task.completed.map((c, i) => `${i + 1}) ${c.task} -> ${c.note}`).join("; ")}`
          : "",
        task.remaining.length ? `Later parts (do NOT start yet): ${task.remaining.join(" | ")}` : "",
        task.linkedToPrevious
          ? "This part continues from the previous part on the current screen - wire it to what is already open/filled; never redo completed parts."
          : task.index > 0
            ? "The previous parts are finished - start this part cleanly without repeating them."
            : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  const screenBlind = !obs.activeWindow && !obs.text && !obs.elements.length;
  const now = new Date();
  const nowStamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const user = `Goal: ${goal}\nGoal kind: ${kind}\nCurrent time: ${nowStamp}${taskBlock}${choice ? `\nThe user answered: ${choice}` : ""}\n\nCurrent screen:\n${screenBlind ? "screen read unavailable - if the task starts by opening or focusing an app/site, issue that action now." : formatObservation(obs)}\n\nPrevious steps:\n${historyText(history)}\n\nNext JSON:`;
  const raw = await llmJson<RawDecision>(settings, sys, user, {
    purpose: "goal",
    maxTokens: 260,
    temperature: 0.2,
    timeoutMs: 90000,
  });
  if (!raw || typeof raw !== "object") {
    return { type: "fail", reason: "the model did not return a usable action" };
  }
  if (raw.fail) return { type: "fail", reason: String(raw.fail).slice(0, 200) };
  const askObj = raw.ask && typeof raw.ask === "object" ? raw.ask : null;
  const askText = askObj
    ? String(askObj.question ?? "")
    : raw.ask !== undefined
      ? String(raw.ask)
      : raw.question !== undefined
        ? String(raw.question)
        : "";
  if (askText.trim()) {
    const optSrc: unknown = askObj ? askObj.options : raw.options;
    const options = (Array.isArray(optSrc) ? optSrc : [])
      .map((o: unknown) => String(o).trim())
      .filter(Boolean)
      .slice(0, 6);
    return { type: "ask", question: askText.trim().slice(0, 200), options };
  }
  if (raw.done) {
    return {
      type: "done",
      summary: String(raw.summary ?? "").slice(0, 200),
      evidence: String(raw.evidence ?? "").slice(0, 160),
    };
  }
  const tool = String(raw.action?.tool ?? raw.tool ?? raw.action?.name ?? "").trim();
  let args = raw.action?.args ?? raw.args ?? {};
  if (typeof args === "string") {
    try {
      args = JSON.parse(args) as Record<string, unknown>;
    } catch {
      args = {};
    }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) args = {};
  if (!ALLOWED_TOOLS.has(tool)) {
    return { type: "fail", reason: `model picked an unsupported tool: ${tool || "none"}` };
  }
  return { type: "act", action: { tool, args: args as Record<string, unknown> } };
}

/* -------- drawing: research reference -> open studio -> real mouse strokes -------- */

export interface Stroke {
  color: string;
  width: number;
  points: number[][];
}

interface RawStrokes {
  strokes?: { color?: string; width?: number; points?: unknown }[];
}

function clampPct(v: unknown, fallback = 0): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

export function normalizeStrokes(raw: unknown): Stroke[] {
  const src = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as RawStrokes).strokes)
      ? (raw as RawStrokes).strokes!
      : [];
  const out: Stroke[] = [];
  for (const s of src.slice(0, 48)) {
    if (!s || !Array.isArray(s.points)) continue;
    const pts: number[][] = [];
    for (const p of s.points.slice(0, 64)) {
      if (Array.isArray(p) && p.length >= 2) pts.push([clampPct(p[0]), clampPct(p[1])]);
      else if (p && typeof p === "object") {
        const o = p as { x?: unknown; y?: unknown };
        if (o.x !== undefined && o.y !== undefined) pts.push([clampPct(o.x), clampPct(o.y)]);
      }
    }
    if (pts.length < 2) continue;
    const color = /^#[0-9a-f]{3,8}$/i.test(String(s.color ?? "")) ? String(s.color) : "#1e293b";
    const width = Math.max(1, Math.min(24, Math.round(Number(s.width) || 4)));
    out.push({ color, width, points: pts });
  }
  return out;
}

const line = (color: string, width: number, pts: number[][]): Stroke => ({ color, width, points: pts });
function ring(cx: number, cy: number, r: number, color: string, width: number, n = 20, ry = r): Stroke {
  const pts: number[][] = [];
  for (let i = 0; i <= n; i++) {
    const a = (Math.PI * 2 * i) / n;
    pts.push([clampPct(cx + Math.cos(a) * r), clampPct(cy + Math.sin(a) * ry)]);
  }
  return { color, width, points: pts };
}

export function fallbackStrokes(subjectRaw: string): Stroke[] {
  const s = subjectRaw.toLowerCase();
  if (/\b(house|home|cottage|hut)\b/.test(s)) {
    return [
      ring(86, 13, 6, "#f59e0b", 5),
      line("#1e293b", 4, [[25, 48], [75, 48], [75, 88], [25, 88], [25, 48]]),
      line("#b91c1c", 5, [[16, 50], [50, 18], [84, 50]]),
      line("#92400e", 4, [[44, 88], [44, 68], [56, 68], [56, 88]]),
      line("#92400e", 3, [[41, 88], [41, 68], [59, 68], [59, 88]]),
      line("#b91c1c", 4, [[64, 26], [64, 14], [72, 14], [72, 35]]),
      line("#2563eb", 3, [[31, 55], [41, 55], [41, 65], [31, 65], [31, 55]]),
      line("#2563eb", 3, [[31, 60], [41, 60]]),
      line("#2563eb", 3, [[36, 55], [36, 65]]),
      line("#15803d", 4, [[8, 89], [92, 89]]),
    ];
  }
  if (/\b(tree|forest|oak)\b/.test(s)) {
    return [
      line("#92400e", 7, [[47, 89], [48, 58]]),
      line("#92400e", 7, [[53, 89], [52, 58]]),
      ring(50, 36, 19, "#15803d", 5),
      ring(36, 46, 12, "#15803d", 4),
      ring(64, 46, 12, "#15803d", 4),
      line("#166534", 3, [[50, 55], [44, 64]]),
      line("#166534", 3, [[50, 55], [57, 64]]),
      line("#15803d", 4, [[10, 90], [90, 90]]),
    ];
  }
  if (/\b(flower|rose|tulip|daisy)\b/.test(s)) {
    const petals: Stroke[] = [];
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI * 2 * i) / 6;
      petals.push(ring(50 + Math.cos(a) * 12, 34 + Math.sin(a) * 12, 8, "#e11d48", 4, 12));
    }
    return [
      line("#15803d", 4, [[50, 88], [50, 46]]),
      line("#15803d", 4, [[50, 68], [38, 58], [50, 62]]),
      line("#15803d", 4, [[50, 74], [62, 64], [50, 68]]),
      ...petals,
      ring(50, 34, 6, "#f59e0b", 4, 14),
    ];
  }
  if (/\b(car|truck|vehicle|bus)\b/.test(s)) {
    return [
      line("#1e293b", 5, [[16, 64], [26, 48], [63, 48], [78, 62], [88, 64], [88, 76], [12, 76], [12, 64], [16, 64]]),
      line("#2563eb", 3, [[30, 52], [60, 52], [70, 62], [24, 62], [30, 52]]),
      ring(30, 78, 8, "#1e293b", 5, 16),
      ring(70, 78, 8, "#1e293b", 5, 16),
      ring(30, 78, 3, "#64748b", 3, 10),
      ring(70, 78, 3, "#64748b", 3, 10),
      line("#f59e0b", 3, [[80, 68], [87, 68]]),
      line("#15803d", 4, [[6, 88], [94, 88]]),
    ];
  }
  if (/\b(cat|kitten)\b/.test(s)) {
    return [
      ring(50, 38, 18, "#1e293b", 4, 22),
      line("#1e293b", 4, [[34, 28], [38, 10], [47, 23]]),
      line("#1e293b", 4, [[66, 28], [62, 10], [53, 23]]),
      ring(43, 37, 2.5, "#1e293b", 3, 10),
      ring(57, 37, 2.5, "#1e293b", 3, 10),
      line("#e11d48", 3, [[47, 44], [53, 44], [50, 48], [47, 44]]),
      line("#64748b", 2, [[34, 44], [20, 41]]),
      line("#64748b", 2, [[34, 48], [20, 49]]),
      line("#64748b", 2, [[66, 44], [80, 41]]),
      line("#64748b", 2, [[66, 48], [80, 49]]),
      line("#1e293b", 4, [[36, 56], [34, 84], [44, 88]]),
      line("#1e293b", 4, [[64, 56], [66, 84], [56, 88]]),
      line("#1e293b", 4, [[36, 74], [64, 74]]),
    ];
  }
  if (/\b(person|man|woman|boy|girl|human|stick figure)\b/.test(s)) {
    return [
      ring(50, 20, 9, "#1e293b", 4, 16),
      line("#1e293b", 4, [[50, 29], [50, 62]]),
      line("#1e293b", 4, [[50, 36], [30, 50]]),
      line("#1e293b", 4, [[50, 36], [70, 50]]),
      line("#1e293b", 4, [[50, 62], [34, 88]]),
      line("#1e293b", 4, [[50, 62], [66, 88]]),
    ];
  }
  /* landscape fallback (mountains, sun, ground) */
  return [
    ring(80, 16, 7, "#f59e0b", 4, 16),
    line("#1e293b", 4, [[8, 82], [36, 28], [54, 60], [68, 40], [92, 82]]),
    line("#1e293b", 3, [[8, 82], [36, 28], [46, 52]]),
    line("#2563eb", 3, [[8, 84], [22, 74], [34, 84]]),
    line("#15803d", 4, [[6, 86], [94, 86]]),
  ];
}

export async function drawingStrokes(
  settings: Settings,
  subject: string,
  refUrl?: string
): Promise<Stroke[]> {
  const sys = `You are a skilled ink and marker artist. Draw "${subject}" on a 100x100 canvas (x right, y down).
Reply JSON only: {"strokes":[{"color":"#1e293b","width":4,"points":[[x,y],[x,y],...]}]}
Use 14-32 curved brush strokes with 5-16 control points each. Trace outlines with smooth curves and arcs (never straight strips or horizontal scanline fills for organic shapes), follow the form with interior shading strokes, vary brush widths like a real brush (2-10), and match the reference image's composition, colors and proportions closely. Keep shapes centered between 6 and 94.`;
  const user = `Subject: ${subject}${refUrl ? `\nReference image (match its shapes and layout closely): ${refUrl}` : ""}\nReturn the stroke JSON.`;
  const raw = await llmJson<RawStrokes>(settings, sys, user, {
    purpose: "draw",
    maxTokens: 1200,
    temperature: 0.4,
    timeoutMs: 90000,
  });
  const strokes = normalizeStrokes(raw);
  return strokes.length >= 2 ? strokes : fallbackStrokes(subject);
}

export interface PaintPayload {
  title: string;
  ref?: string;
  strokes: Stroke[];
}

export interface PaintResult {
  ok: boolean;
  drawn?: number;
  traced?: boolean;
  imageDataUrl?: string;
  error?: string;
  siteUrl?: string;
}

export interface DrawIO {
  findReference: (subject: string) => Promise<ImageRef | null>;
  paint: (payload: PaintPayload) => Promise<PaintResult>;
  strokes?: (subject: string, refUrl?: string) => Promise<Stroke[]>;
  onEvent?: (text: string) => void;
}

export interface DrawOutcome {
  ok: boolean;
  summary: string;
  strokes: number;
  reference: ImageRef | null;
  result?: PaintResult;
}

export async function drawGoal(subjectRaw: string, settings: Settings, io: DrawIO): Promise<DrawOutcome> {
  const subject = String(subjectRaw ?? "").replace(/^(?:a|an|the)\s+/i, "").trim() || "landscape";
  io.onEvent?.(`Looking for a reference drawing of ${subject}`);
  let reference: ImageRef | null = null;
  try {
    reference = await io.findReference(subject);
  } catch {
    reference = null;
  }
  io.onEvent?.(reference ? `Using reference: ${reference.title || reference.url}` : "No reference found - drawing from memory");
  const strokes = io.strokes
    ? await io.strokes(subject, reference?.url)
    : await drawingStrokes(settings, subject, reference?.url);
  io.onEvent?.(`Painting ${subject} on the canvas`);
  const result = await io.paint({
    title: `ROOKI - ${subject}`,
    ref: reference?.url,
    strokes,
  });
  if (!result.ok) {
    return {
      ok: false,
      summary: `I couldn't paint ${subject}: ${result.error || "paint bridge unavailable"}.`,
      strokes: 0,
      reference,
      result,
    };
  }
  return {
    ok: true,
    summary: `Drew ${subject} with ${result.drawn ?? strokes.length} real brush strokes${reference ? ` from a reference image` : ""}.`,
    strokes: result.drawn ?? strokes.length,
    reference,
    result,
  };
}
