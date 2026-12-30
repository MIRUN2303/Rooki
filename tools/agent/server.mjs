import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as memory from "./memory.mjs";

/* ROOKI local agent bridge.
   HTTP shim on 127.0.0.1:8766 -> whitelisted PowerShell capabilities.
   Only predefined tool names are accepted — no arbitrary exec. Plus a
   Playwright page-text crawler for research (no shell involved). */

const __dirname = dirname(fileURLToPath(import.meta.url));
const PS = join(__dirname, "agent.ps1");
const PORT = 8766;

/* ---------------- Playwright crawler (real browser page text) ----------------
   One headless Chromium lives for the whole server; each crawl gets a fresh
   page. Inner text of the rendered page is returned (JS-heavy sites work). */
let browser = null;

async function getBrowser() {
  const { chromium } = await import("playwright");
  if (!browser || !browser.isConnected()) browser = await chromium.launch({ headless: true });
  return browser;
}

async function crawl(url) {
  try {
    const b = await getBrowser();
    const page = await b.newPage();
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
      await page.waitForTimeout(1500); /* let JS-rendered content settle */
      const { title, text } = await page.evaluate(() => ({
        title: document.title ?? "",
        text: (document.body?.innerText ?? "").replace(/\s+/g, " ").trim(),
      }));
      return { ok: true, url, title, text: text.slice(0, 8000) };
    } finally {
      await page.close().catch(() => {});
    }
  } catch (e) {
    return { ok: false, url, error: e?.message ?? String(e) };
  }
}

/* Real-browser image extraction from a page: meta previews + rendered <img>
   elements with resolution hints so relevance ranking can drop icons/trackers. */
async function pageImages(target, query) {
  try {
    const b = await getBrowser();
    const page = await b.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 20000 });
      await page.waitForTimeout(1000);
      const data = await page.evaluate(() => {
        const out = [];
        const seen = new Set();
        const abs = (u) => {
          try {
            const x = new URL(String(u || "").trim(), location.href).href;
            return /^https?:\/\//i.test(x) ? x : "";
          } catch {
            return "";
          }
        };
        const add = (rawUrl, title, width, height, kind) => {
          const url = abs(rawUrl);
          if (!url || seen.has(url)) return;
          if (/\.(?:svg|ico|gif)(?:[?#]|$)/i.test(url)) return;
          if (/(?:sprite|spacer|pixel|tracking|1x1|blank\.)/i.test(url)) return;
          const w = Number(width) || 0;
          const h = Number(height) || 0;
          if (w && w < 120) return;
          if (h && h < 100) return;
          seen.add(url);
          out.push({
            url,
            thumb: url,
            title: String(title || "").replace(/\s+/g, " ").trim().slice(0, 160),
            width: w,
            height: h,
            kind,
          });
        };
        document
          .querySelectorAll('meta[property="og:image"],meta[name="og:image"],meta[name="twitter:image"],meta[property="twitter:image"],link[rel="image_src"]')
          .forEach((el) => {
            const content = el.getAttribute("content") || el.getAttribute("href") || "";
            add(content, document.title || "page image", 0, 0, "meta");
          });
        document.querySelectorAll("img").forEach((img) => {
          const srcset = (img.getAttribute("srcset") || "").trim();
          let best = img.currentSrc || img.src || img.getAttribute("data-src") || img.getAttribute("data-lazy-src") || "";
          if (!best && srcset) best = srcset.split(",").pop()?.trim().split(/\s+/)[0] || "";
          const title = img.alt || img.title || img.getAttribute("aria-label") || document.title || "";
          add(best, title, img.naturalWidth || img.width, img.naturalHeight || img.height, "img");
        });
        return {
          url: location.href,
          title: document.title || "",
          images: out.slice(0, 36),
        };
      });
      return { ok: true, url: data.url || target, title: data.title, images: data.images };
    } finally {
      await page.close().catch(() => {});
    }
  } catch (e) {
    return { ok: false, url: target, error: e?.message ?? String(e), images: [] };
  }
}

/* Real-browser web search fallback for JavaScript-heavy / blocked pages. */
async function browserSearch(query) {
  const b = await getBrowser();
  const engines = [
    {
      id: "duckduckgo",
      url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      parse: () =>
        [...document.querySelectorAll(".result")].map((el) => {
          const a = el.querySelector(".result__a");
          const sn = el.querySelector(".result__snippet");
          return {
            name: a?.textContent?.trim() ?? "",
            href: a?.getAttribute("href") ?? "",
            excerpt: sn?.textContent?.trim() ?? "",
          };
        }),
    },
    {
      id: "bing",
      url: `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
      parse: () =>
        [...document.querySelectorAll("li.b_algo")].map((el) => {
          const a = el.querySelector("h2 a");
          const sn = el.querySelector(".b_caption p, .b_algoSlug");
          return {
            name: a?.textContent?.trim() ?? "",
            href: a?.getAttribute("href") ?? "",
            excerpt: sn?.textContent?.trim() ?? "",
          };
        }),
    },
    {
      id: "google",
      url: `https://www.google.com/search?q=${encodeURIComponent(query)}&num=10`,
      parse: () =>
        [...document.querySelectorAll("a h3")].map((h3) => {
          const a = h3.closest("a");
          const block = h3.closest("div.g, div.MjjYud, div");
          const sn = block?.querySelector(".VwiC3b, .IsZvec, .lEBKkf");
          return {
            name: h3.textContent?.trim() ?? "",
            href: a?.getAttribute("href") ?? "",
            excerpt: sn?.textContent?.trim() ?? "",
          };
        }),
    },
    {
      id: "brave",
      url: `https://search.brave.com/search?q=${encodeURIComponent(query)}`,
      parse: () =>
        [...document.querySelectorAll("div.snippet")].map((el) => {
          const a = el.querySelector("a");
          const sn = el.querySelector(".snippet-description, .snippet-content");
          return {
            name: el.querySelector(".title, h3, a")?.textContent?.trim() ?? "",
            href: a?.getAttribute("href") ?? "",
            excerpt: sn?.textContent?.trim() ?? "",
          };
        }),
    },
  ];
  const settled = await Promise.all(
    engines.map(async (engine) => {
      const page = await b.newPage({ viewport: { width: 1280, height: 900 } });
      try {
        await page.goto(engine.url, { waitUntil: "domcontentloaded", timeout: 18000 });
        await page.waitForTimeout(1000);
        const raw = await page.evaluate(engine.parse);
        const out = [];
        const seen = new Set();
        for (const r of raw) {
          let href = r.href || "";
          try {
            const u = new URL(href, "https://www.google.com");
            const uddg = u.searchParams.get("uddg");
            if (uddg) href = decodeURIComponent(uddg);
          } catch {
            /* keep href */
          }
          if (!r.name || !/^https?:\/\//i.test(href)) continue;
          try {
            if (new URL(href).hostname.includes("google.")) continue;
          } catch { continue; }
          if (seen.has(href)) continue;
          seen.add(href);
          out.push({
            name: r.name.slice(0, 160),
            url: href,
            domain: new URL(href).hostname.replace(/^www\./, ""),
            excerpt: (r.excerpt || "").slice(0, 320),
          });
        }
        return { engine: engine.id, results: out.slice(0, 12) };
      } catch {
        return { engine: engine.id, results: [] };
      } finally {
        await page.close().catch(() => {});
      }
    })
  );
  /* round-robin merge across engines so every engine contributes near the top */
  const merged = [];
  const seen = new Set();
  const maxLen = Math.max(0, ...settled.map((s) => s.results.length));
  for (let i = 0; i < maxLen && merged.length < 20; i++) {
    for (const s of settled) {
      const r = s.results[i];
      if (!r) continue;
      const key = r.url.replace(/[?#].*$/, "").replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/+$/, "").toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(r);
      if (merged.length >= 20) break;
    }
  }
  if (merged.length) {
    return {
      ok: true,
      engines: settled.filter((s) => s.results.length).map((s) => s.engine),
      results: merged,
    };
  }
  return { ok: false, error: "browser search returned no results", results: [] };
}

async function crawlImages(urls, query) {
  const targets = [...new Set((urls || []).map((u) => String(u || "").trim()).filter((u) => /^https?:\/\//i.test(u)))].slice(0, 4);
  const settled = await Promise.allSettled(targets.map((u) => pageImages(u, query)));
  const out = [];
  const seen = new Set();
  const pages = [];
  for (let i = 0; i < settled.length; i++) {
    const r = settled[i];
    if (r.status !== "fulfilled" || !r.value?.ok) continue;
    pages.push({ url: r.value.url || targets[i], title: r.value.title || "" });
    for (const im of r.value.images || []) {
      if (!im.url || seen.has(im.url)) continue;
      seen.add(im.url);
      out.push({ ...im, source: r.value.url || targets[i], pageTitle: r.value.title || "", title: im.title || r.value.title || "" });
    }
  }
  return { ok: true, images: out.slice(0, 80), pages };
}
const TOOLS = new Set([
  "system.volume_get",
  "system.volume_set",
  "system.volume_delta",
  "system.volume_mute",
  "system.brightness_get",
  "system.brightness_set",
  "wifi.status",
  "wifi.list",
  "wifi.connect",
  "wifi.toggle",
  "bt.status",
  "bt.list",
  "bt.toggle",
  "system.info",
  "storage.usage",
  "app.list",
  "app.open",
  "app.close",
  "app.focus",
  "browser.open",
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
  "media.play_pause",
  "media.next",
  "media.previous",
  "cursor.get",
  "cursor.move",
  "cursor.click",
  "cursor.scroll",
  "cursor.drag",
  "screen.look",
]);

function run(tool, args) {
  const body = JSON.stringify(args ?? {});
  const candidates = process.env.PWSH
    ? [process.env.PWSH]
    : ["pwsh.exe", "powershell.exe"];
  return new Promise((resolve) => {
    let tried = 0;
    const spawnOne = (exe, priorErr) => {
      const child = spawn(exe, ["-NoProfile", "-File", PS, "-tool", tool, "-argsJson", body], {
        windowsHide: true,
        timeout: 60000,
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", (e) => {
        if (tried < candidates.length) return spawnOne(candidates[tried++], e);
        resolve({ ok: false, error: "agent-ps missing: " + (priorErr?.message ?? e.message) });
      });
      child.on("close", (code) => {
        const line = out.trim().split(/\r?\n/).pop();
        if (line && line.startsWith("{")) {
          try {
            return resolve(JSON.parse(line));
          } catch {
            /* fall through */
          }
        }
        resolve({ ok: false, error: err.trim() || out.trim() || `exit ${code}` });
      });
    };
    spawnOne(candidates[tried++]);
  });
}

createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.end();
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/ping") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, port: PORT }));
  }
  if (req.method === "POST" && url.pathname === "/web/crawl") {
    let body = "";
    for await (const chunk of req) body += chunk;
    let target = "";
    try {
      target = String(JSON.parse(body).url ?? "").trim();
    } catch {
      /* fall through */
    }
    if (!/^https?:\/\/.+/i.test(target)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: "bad url" }));
    }
    const t0 = Date.now();
    const result = await crawl(target);
    result.ms = Date.now() - t0;
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(result));
  }
  /* ── Memory endpoints ─────────────────────────────────────────────────── */
  if (req.method === "POST" && url.pathname === "/web/images") {
    let body = "";
    for await (const chunk of req) body += chunk;
    let urls = [];
    let query = "";
    try {
      const parsed = JSON.parse(body);
      urls = Array.isArray(parsed.urls) ? parsed.urls : parsed.url ? [parsed.url] : [];
      query = String(parsed.query ?? "");
    } catch {
      /* fall through */
    }
    if (!urls.length) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: "urls required", images: [] }));
    }
    const t0 = Date.now();
    const result = await crawlImages(urls, query);
    result.ms = Date.now() - t0;
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(result));
  }
  if (req.method === "POST" && url.pathname === "/web/search") {
    let body = "";
    for await (const chunk of req) body += chunk;
    let query = "";
    try {
      query = String(JSON.parse(body).query ?? "").trim();
    } catch {
      /* fall through */
    }
    if (!query) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: "query required", results: [] }));
    }
    const t0 = Date.now();
    const result = await browserSearch(query);
    result.ms = Date.now() - t0;
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(result));
  }
  if (req.method === "GET" && url.pathname === "/memory/get") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, memory: memory.formatForPrompt() }));
  }
  if (req.method === "POST" && url.pathname === "/memory/update") {
    let body = "";
    for await (const chunk of req) body += chunk;
    let delta;
    try { delta = JSON.parse(body); } catch { delta = null; }
    const result = memory.update(delta);
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, updated: true }));
  }
  if (req.method === "POST" && url.pathname === "/memory/session") {
    let body = "";
    for await (const chunk of req) body += chunk;
    let summary, language;
    try { ({ summary, language } = JSON.parse(body)); } catch { summary = ""; }
    memory.saveSessionSummary(summary, language);
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (req.method === "POST" && url.pathname === "/memory/forget") {
    let body = "";
    for await (const chunk of req) body += chunk;
    let key, category;
    try { ({ key, category } = JSON.parse(body)); } catch { key = ""; }
    const removed = memory.forget(key, category);
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, removed }));
  }

  if (req.method !== "POST" || url.pathname !== "/call") {
    res.writeHead(404, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: false, error: "not found" }));
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  let tool, args;
  try {
    ({ tool, args } = JSON.parse(body));
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: false, error: "bad json" }));
  }
  if (!TOOLS.has(tool)) {
    res.writeHead(400, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: false, error: "unknown tool: " + tool }));
  }
  const t0 = Date.now();
  const result = await run(tool, args);
  result.ms = Date.now() - t0;
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(result));
}).listen(PORT, "127.0.0.1", () => {
  console.log(`ROOKI agent bridge listening on http://127.0.0.1:${PORT}`);
});