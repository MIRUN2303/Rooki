/* Fast bind for clear mouse/screen commands so voice control feels instant.
   Ambiguous requests still go through the model and the cursor.* tools. */

export interface CursorCommand {
  tool: "cursor.get" | "cursor.move" | "cursor.click" | "cursor.scroll" | "cursor.drag";
  args: Record<string, unknown>;
}

const POSITIONS: Record<string, string> = {
  "top left": "top-left",
  "upper left": "top-left",
  "top right": "top-right",
  "upper right": "top-right",
  "top center": "top-center",
  "top middle": "top-center",
  "top centre": "top-center",
  "center": "center",
  "centre": "center",
  "middle": "center",
  "center of the screen": "center",
  "middle of the screen": "center",
  "middle left": "middle-left",
  "center left": "middle-left",
  "middle right": "middle-right",
  "center right": "middle-right",
  "left middle": "middle-left",
  "right middle": "middle-right",
  "bottom left": "bottom-left",
  "lower left": "bottom-left",
  "bottom right": "bottom-right",
  "lower right": "bottom-right",
  "bottom center": "bottom-center",
  "bottom middle": "bottom-center",
  "bottom centre": "bottom-center",
  left: "middle-left",
  right: "middle-right",
  top: "top-center",
  bottom: "bottom-center",
};

export function namedPosition(raw: string): string | null {
  let s = String(raw ?? "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/[.!?]+$/g, "")
    .replace(/^(?:the|my)\s+/, "")
    .replace(/\s+(?:corner|side|edge)$/, "")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/^(?:screen|the screen)\s+/, "");
  return POSITIONS[s] ?? null;
}

function coords(raw: string): { x: number; y: number } | null {
  const m = /^(-?\d+)\s*(?:,|\s)\s*(-?\d+)$/.exec(raw.trim());
  if (!m) return null;
  const x = Number(m[1]);
  const y = Number(m[2]);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

export function parseCursorPhrase(raw: string): CursorCommand | null {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^(?:please|hey rooki|rooki|can you|could you|would you)\s+/, "")
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return null;

  /* where is the cursor */
  if (
    /^(?:where(?:'s| is) (?:the |my )?(?:cursor|mouse|pointer)|(?:cursor|mouse|pointer) (?:position|location)|get (?:the )?(?:cursor|mouse) position)$/.test(
      s
    )
  ) {
    return { tool: "cursor.get", args: {} };
  }

  /* scroll */
  const scroll1 = /^scroll\s+(up|down)(?:\s+(?:by\s+)?(\d+))?(?:\s+(?:clicks?|steps?|times?))?$/.exec(s);
  const scroll2 = /^scroll\s+(\d+)\s+(?:clicks?\s+|steps?\s+)?(up|down)$/.exec(s);
  if (scroll1 || scroll2) {
    const dir = scroll1 ? scroll1[1] : scroll2![2];
    const amt = Number((scroll1 ? scroll1[2] : scroll2![1]) ?? 3);
    return { tool: "cursor.scroll", args: { direction: dir, amount: Number.isFinite(amt) ? amt : 3 } };
  }

  /* drag from x y to x y */
  const drag = /^drag\s+(?:from\s+)?(\d+)\s*[,\s]\s*(\d+)\s+to\s+(\d+)\s*[,\s]\s*(\d+)$/.exec(s);
  if (drag) {
    return {
      tool: "cursor.drag",
      args: { x1: Number(drag[1]), y1: Number(drag[2]), x2: Number(drag[3]), y2: Number(drag[4]) },
    };
  }

  /* move cursor ... */
  const mv = /^(?:move|put|bring|take|send)\s+(?:the\s+)?(?:cursor|mouse|pointer)\s+(.+)$/.exec(s);
  if (mv) {
    const rest = mv[1].trim().replace(/^to\s+/, "").trim();
    const c = coords(rest);
    if (c) return { tool: "cursor.move", args: c };
    const pos = namedPosition(rest);
    if (pos) return { tool: "cursor.move", args: { position: pos } };
    const rel =
      /^(?:(?:move|go)\s+)?(left|right|up|down)\s*(?:by\s+)?(\d+)?\s*(?:px|pixels?)?$/.exec(rest) ??
      /^(?:by\s+)?(\d+)\s*(?:px|pixels?)?\s*(left|right|up|down)$/.exec(rest);
    if (rel) {
      let dir: string;
      let n: number;
      if (/^(left|right|up|down)$/.test(rel[1])) {
        dir = rel[1];
        n = Number(rel[2] ?? 100);
      } else {
        n = Number(rel[1]);
        dir = rel[2];
      }
      if (!Number.isFinite(n) || n <= 0) n = 100;
      const args: Record<string, unknown> = {};
      if (dir === "left") args.dx = -n;
      if (dir === "right") args.dx = n;
      if (dir === "up") args.dy = -n;
      if (dir === "down") args.dy = n;
      return { tool: "cursor.move", args };
    }
    return null;
  }

  /* choose/select a visible option or answer */
  const sel = /^(?:select|choose|pick)\s+(.+)$/.exec(s);
  if (sel) {
    let rest = sel[1]
      .trim()
      .replace(/^(?:the\s+)?option\s+/, "")
      .replace(/\s+option$/, "")
      .replace(/^(?:the|a|an)\s+/, "")
      .replace(/^["']|["']$/g, "")
      .trim();
    if (/^(?:second|2nd)$/.test(rest)) rest = "2";
    else if (/^(?:first|1st)$/.test(rest)) rest = "1";
    else if (/^(?:third|3rd)$/.test(rest)) rest = "3";
    else if (/^(?:fourth|4th)$/.test(rest)) rest = "4";
    else if (/^(?:fifth|5th)$/.test(rest)) rest = "5";
    if (rest && !/^(?:all|everything|text|all text)$/.test(rest)) {
      return { tool: "cursor.click", args: { name: rest } };
    }
  }

  /* click ... */
  const clk =
    /^(?:(double|right|left)\s+)?click(?:\s+(?:on|at))?(?:\s+(.*))?$/.exec(s) ??
    /^(?:(double|right|left)\s+)?click\s+(.+)$/.exec(s);
  if (clk) {
    const kind = clk[1] ?? "";
    let rest = (clk[2] ?? "").trim().replace(/^the\s+/, "").replace(/^on\s+(?:the\s+)?/, "");
    const args: Record<string, unknown> = {};
    if (kind === "right") args.button = "right";
    if (kind === "double") args.clicks = 2;
    if (!rest || /^(?:here|there|it|this|that|current position)$/.test(rest)) {
      return { tool: "cursor.click", args };
    }
    const c = coords(rest.replace(/\s+with\s+.*$/, "").trim());
    if (c) return { tool: "cursor.click", args: { ...args, ...c } };
    /* named target: "the Send button" -> Send */
    rest = rest.replace(/\s+(?:button|link|tab|icon|menu|menu item|item|field|box|checkbox)$/, "").trim();
    const pos = namedPosition(rest);
    if (pos) return { tool: "cursor.click", args: { ...args, position: pos } };
    if (!rest) return null;
    return { tool: "cursor.click", args: { ...args, name: rest } };
  }

  return null;
}
