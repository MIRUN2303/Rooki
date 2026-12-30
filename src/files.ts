/* Fast bind for clear file/folder reading commands ("list files in D:\x",
   "read file C:\notes.txt", "what drives are there"). Ambiguous requests go
   through the model and the files.* tools. */

export interface FileCommand {
  tool:
    | "files.read"
    | "files.list"
    | "files.search"
    | "files.drives"
    | "files.mkdir"
    | "files.write"
    | "files.move"
    | "files.copy"
    | "files.open";
  args: Record<string, unknown>;
}

function normPath(raw: string): string {
  let p = raw.trim().replace(/^["']|["']$/g, "").replace(/[.,;?!]+$/g, "").trim();
  if (!p) return "";
  const drive = /^(?:the\s+)?(?:drive\s+)?([a-z])\s*(?:drive|disk)?$/i.exec(p);
  if (drive) return `${drive[1].toUpperCase()}:\\`;
  if (/^(?:home|user home|my home|home folder)$/i.test(p)) return "~";
  return p;
}

function looksPath(p: string): boolean {
  return /^(?:[a-z]:[\\/]|~|\\\\|\/)/i.test(p) || /^[a-z]:$/i.test(p);
}

function splitInPhrase(s: string): { query: string; path?: string } {
  const m = /^(.+?)\s+(?:in|inside|under|on)\s+(.+)$/i.exec(s.trim());
  if (!m) return { query: s.trim() };
  return { query: m[1].trim(), path: normPath(m[2]) || undefined };
}

export function parseFilePhrase(raw: string): FileCommand | null {
  const s = String(raw ?? "")
    .trim()
    .replace(/^(?:please|hey rooki|rooki|can you|could you|would you)\s+/i, "")
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || s.length > 220) return null;

  if (
    /^(?:what|which|list|show)\s+(?:all\s+)?(?:the\s+)?(?:drives?|disks?)(?:\s+(?:are\s+)?(?:there|on\s+(?:my|this)\s+(?:system|computer|pc)))?$/i.test(s) ||
    /^(?:what|which)\s+drives?\s+(?:do\s+i\s+have|are\s+available)$/i.test(s)
  ) {
    return { tool: "files.drives", args: {} };
  }

  /* open a file/folder in Explorer or its default app */
  const open =
    /^(?:open|launch)\s+(?:the\s+)?(?:file|folder|directory)\s+(.+)$/i.exec(s) ??
    /^open\s+(.+)$/i.exec(s);
  if (open) {
    const p = normPath(open[1]);
    if (p && looksPath(p)) return { tool: "files.open", args: { path: p } };
  }

  /* create a folder */
  const mkdir = /^(?:create|make|new|add)\s+(?:a\s+|the\s+|new\s+)*(?:folder|directory|dir)\s+(?:at\s+|in\s+|named\s+|called\s+)?(.+)$/i.exec(s);
  if (mkdir) {
    let p = normPath(mkdir[1]);
    if (!looksPath(p)) {
      const m = /^(.+?)\s+(?:in|inside|under|on)\s+(.+)$/i.exec(mkdir[1].trim());
      const base = m ? normPath(m[2]) : "";
      if (m && looksPath(base)) p = `${base.replace(/[\\/]+$/, "")}\\${m[1].trim()}`;
    }
    if (looksPath(p)) return { tool: "files.mkdir", args: { path: p } };
  }

  /* write/append text to a file */
  const writeFile = /^(?:write|save|create)\s+(?:a\s+)?(?:new\s+)?file\s+(.+?)\s+(?:with\s+(?:content|text)\s+|containing\s+)(.+)$/i.exec(s);
  if (writeFile) {
    const p = normPath(writeFile[1]);
    if (looksPath(p)) return { tool: "files.write", args: { path: p, content: writeFile[2].replace(/^["']|["']$/g, "") } };
  }
  const append = /^append\s+(.+?)\s+(?:to|into)\s+(.+)$/i.exec(s);
  if (append) {
    const p = normPath(append[2]);
    if (looksPath(p)) return { tool: "files.write", args: { path: p, content: append[1].replace(/^["']|["']$/g, ""), append: true } };
  }
  const writeTo = /^(?:write|save|put)\s+(.+?)\s+(?:to|into)\s+(.+)$/i.exec(s);
  if (writeTo) {
    const p = normPath(writeTo[2]);
    if (looksPath(p)) return { tool: "files.write", args: { path: p, content: writeTo[1].replace(/^["']|["']$/g, "") } };
  }

  /* move/rename and copy */
  const move = /^(?:move|rename)\s+(?:the\s+)?(?:file\s+|folder\s+|directory\s+)?(.+?)\s+(?:to|as)\s+(.+)$/i.exec(s);
  if (move) {
    const src = normPath(move[1]);
    const dest = normPath(move[2]);
    if (looksPath(src) && dest) return { tool: "files.move", args: { path: src, destination: dest } };
  }
  const copy = /^(?:copy|duplicate)\s+(?:the\s+)?(?:file\s+|folder\s+|directory\s+)?(.+?)\s+to\s+(.+)$/i.exec(s);
  if (copy) {
    const src = normPath(copy[1]);
    const dest = normPath(copy[2]);
    if (looksPath(src) && looksPath(dest)) return { tool: "files.copy", args: { path: src, destination: dest } };
  }

  /* search for files/folders by name (optionally scoped to a folder) */
  const search = /^(?:find|search(?:\s+for)?|look\s+for|locate)\s+(?:a\s+|the\s+|any\s+|some\s+)?(?:files?|folders?)\s+(?:named\s+|called\s+)?(.+)$/i.exec(s);
  if (search) {
    const { query, path } = splitInPhrase(search[1]);
    if (query && query.length <= 100) {
      return { tool: "files.search", args: path ? { query, path } : { query } };
    }
  }

  /* list a folder */
  const list =
    /^(?:list|show|read|browse)\s+(?:me\s+)?(?:the\s+)?(?:contents?\s+of\s+)?(?:the\s+)?(?:folder|directory|dir)\s+(.+)$/i.exec(s) ??
    /^(?:list|show|read|browse)\s+(?:me\s+)?(?:the\s+)?(?:contents?\s+of\s+)?(?:the\s+)?files?\s+(?:in|inside|under|from|on)\s+(.+)$/i.exec(s) ??
    /^(?:list|browse)\s+(?:the\s+)?(?:folder\s+|directory\s+)?(.+)$/i.exec(s) ??
    /^what(?:'s| is)\s+(?:in|inside)\s+(.+)$/i.exec(s);
  if (list) {
    const p = normPath(list[1]);
    if (p && (/^(?:[a-z]:[\\/]|~|\\\\|\/)/i.test(p) || /^(?:the\s+)?(?:folder|directory)$/i.test(p) || /^[a-z]:\\?$/i.test(p))) {
      return { tool: "files.list", args: { path: p } };
    }
  }

  /* read a file or folder */
  const read =
    /^(?:read|show|cat|display|view)\s+(?:me\s+)?(?:the\s+)?(?:file|contents?\s+of(?:\s+file)?)\s+(.+)$/i.exec(s) ??
    /^(?:read|cat)\s+(.+)$/i.exec(s);
  if (read) {
    const p = normPath(read[1]);
    if (p && /^(?:[a-z]:[\\/]|~|\\\\|\/)/i.test(p)) {
      return { tool: "files.read", args: { path: p } };
    }
  }

  return null;
}
