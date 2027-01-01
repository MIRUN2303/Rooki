/* Loop guard + fail-closed tool governance, ported from OpenJarvis
   (agents/loop_guard.py + orchestrator before_tool_call hook) in plain TS. */

export interface LoopGuardConfig {
  maxIdenticalCalls?: number;
  pingPongWindow?: number;
  pollToolBudget?: number;
  warnBeforeBlock?: boolean;
  isPollingTool?: (tool: string) => boolean;
}

export interface LoopVerdict {
  blocked: boolean;
  warned: boolean;
  reason: string;
}

function stableValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stableValue);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = stableValue((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}

export function canonicalArgs(args: unknown): string {
  try {
    return JSON.stringify(stableValue(args ?? {}));
  } catch {
    return String(args);
  }
}

/* Read-only polling tools that deserve a tighter per-tool budget. */
export const isPollingToolName = (tool: string): boolean =>
  /^(?:wait|app\.list|files\.(?:recent|list|search)|memory\.recall|screen\.look)$/.test(tool);

export class LoopGuard {
  private callCounts = new Map<string, number>();
  private perToolCounts = new Map<string, number>();
  private seq: string[] = [];
  private warned = new Set<string>();
  private maxIdentical: number;
  private pingPongWindow: number;
  private pollBudget: number;
  private warnBeforeBlock: boolean;
  private isPollingTool?: (tool: string) => boolean;

  constructor(config: LoopGuardConfig = {}) {
    this.maxIdentical = config.maxIdenticalCalls ?? 3;
    this.pingPongWindow = config.pingPongWindow ?? 6;
    this.pollBudget = config.pollToolBudget ?? 5;
    this.warnBeforeBlock = config.warnBeforeBlock ?? true;
    this.isPollingTool = config.isPollingTool;
  }

  reset(): void {
    this.callCounts.clear();
    this.perToolCounts.clear();
    this.seq = [];
    this.warned.clear();
  }

  checkCall(tool: string, args: unknown): LoopVerdict {
    const key = `${tool}:${canonicalArgs(args)}`;
    const count = (this.callCounts.get(key) ?? 0) + 1;
    this.callCounts.set(key, count);
    const toolCount = (this.perToolCounts.get(tool) ?? 0) + 1;
    this.perToolCounts.set(tool, toolCount);
    this.seq.push(key);
    const keep = Math.max(this.pingPongWindow * 2, 6);
    if (this.seq.length > keep) this.seq.splice(0, this.seq.length - keep);

    let blocked = false;
    let reason = "";
    let warnKey = "";
    if (count > this.maxIdentical) {
      blocked = true;
      warnKey = `identical:${key}`;
      reason = `Identical call to '${tool}' repeated ${count} times (max ${this.maxIdentical}).`;
    } else if ((!this.isPollingTool || this.isPollingTool(tool)) && toolCount > this.pollBudget) {
      blocked = true;
      warnKey = `poll:${tool}`;
      reason = `Tool '${tool}' exceeded poll budget (${this.pollBudget}).`;
    } else if (this.detectPingPong()) {
      blocked = true;
      warnKey = "ping_pong";
      reason = "Repetitive tool-calling pattern detected (ping-pong).";
    }
    if (!blocked) return { blocked: false, warned: false, reason: "" };
    if (this.warnBeforeBlock && !this.warned.has(warnKey)) {
      this.warned.add(warnKey);
      return { blocked: false, warned: true, reason };
    }
    return { blocked: true, warned: false, reason };
  }

  private detectPingPong(): boolean {
    const n = this.seq.length;
    for (const period of [2, 3]) {
      if (n < period * 2) continue;
      const tail = this.seq.slice(-period * 2);
      let ok = true;
      for (let i = 0; i < tail.length; i++) {
        if (tail[i] !== tail[i % period]) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
    return false;
  }
}

export interface GovernedTool {
  name: string;
  permission?: string;
}

export interface ToolGate {
  allowed: boolean;
  reason?: string;
}

/* Fail-closed: unknown tool, malformed args, unknown permission or an
   unconfirmed confirm-only tool are all denied. Only literal true confirms. */
export function authorizeToolCall(
  tool: GovernedTool | undefined,
  args: unknown,
  confirmed: boolean
): ToolGate {
  if (!tool) return { allowed: false, reason: "unknown tool" };
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return { allowed: false, reason: "invalid tool arguments" };
  }
  if (tool.permission !== "auto" && tool.permission !== "confirm") {
    return { allowed: false, reason: "tool permission is not defined" };
  }
  if (tool.permission === "confirm" && confirmed !== true) {
    return { allowed: false, reason: "confirmation required" };
  }
  return { allowed: true };
}
