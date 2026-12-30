/* Fast bind for clear file/folder reading commands ("list files in D:\x",
   "read file C:\notes.txt", "what drives are there"). Ambiguous requests go
   through the model and the files.* tools. */

export interface FileCommand {
  tool: "files.read" | "files.list" | "files.search" | "files.drives";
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
    /^(?:list|show|read|open|browse)\s+(?:me\s+)?(?:the\s+)?(?:contents?\s+of\s+)?(?:the\s+)?(?:folder|directory|dir)\s+(.+)$/i.exec(s) ??
    /^(?:list|show|read|open|browse)\s+(?:me\s+)?(?:the\s+)?(?:contents?\s+of\s+)?(?:the\s+)?files?\s+(?:in|inside|under|from|on)\s+(.+)$/i.exec(s) ??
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
    /^(?:read|show|cat|display|view|open)\s+(?:me\s+)?(?:the\s+)?(?:file|contents?\s+of(?:\s+file)?)\s+(.+)$/i.exec(s) ??
    /^(?:read|cat)\s+(.+)$/i.exec(s);
  if (read) {
    const p = normPath(read[1]);
    if (p && /^(?:[a-z]:[\\/]|~|\\\\|\/)/i.test(p)) {
      return { tool: "files.read", args: { path: p } };
    }
  }

  return null;
}
