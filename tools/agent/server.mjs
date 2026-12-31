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

/* Use bundled Playwright Chromium when present, then installed Chrome/Edge. */
async function launchChromium(opts) {
  const { chromium } = await import("playwright");
  let lastErr = null;
  for (const channel of [undefined, "chrome", "msedge"]) {
    try {
      return await chromium.launch(channel ? { ...opts, channel } : opts);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function getBrowser() {
  if (!browser || !browser.isConnected()) browser = await launchChromium({ headless: true });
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

/* ---------------- ROOKI Paint: local painting site + real mouse drawing ----------------
   A tiny canvas studio served at /paint. The goal engine opens it in a visible
   browser window and paints strokes through Playwright mouse input, so the
   drawing is produced by real browser interaction on a real page. */
const PAINT_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>ROOKI Paint</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:"Segoe UI",system-ui,sans-serif;background:#0f1420;color:#e6edff;height:100vh;display:flex;flex-direction:column;overflow:hidden}
  header{display:flex;align-items:center;gap:12px;padding:12px 18px;background:#151c2d;border-bottom:1px solid #25314d}
  .dot{width:10px;height:10px;border-radius:50%;background:#60a5fa;box-shadow:0 0 12px #60a5fa}
  h1{font-size:15px;letter-spacing:.08em}
  #title{font-size:13px;color:#9db4dd;margin-left:8px}
  main{flex:1;display:flex;min-height:0;gap:14px;padding:14px}
  .stage{flex:1;display:grid;place-items:center;background:#141a29;border:1px solid #263352;border-radius:14px;min-width:0}
  canvas{background:#fff;border-radius:10px;box-shadow:0 12px 40px rgba(0,0,0,.45);max-width:100%;max-height:100%}
  aside{width:230px;background:#141a29;border:1px solid #263352;border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:10px}
  aside h2{font-size:11px;letter-spacing:.14em;color:#8ba4d4;text-transform:uppercase}
  #ref{width:100%;height:170px;object-fit:contain;background:#0c1220;border-radius:8px;border:1px solid #263352}
  #reflink{font-size:11px;color:#7f97c4;word-break:break-all}
  .tools{display:flex;gap:8px;align-items:center;font-size:12px;color:#9db4dd}
  .swatch{width:18px;height:18px;border-radius:50%;border:2px solid #fff}
</style></head><body>
<header><span class="dot"></span><h1>ROOKI PAINT</h1><span id="title"></span></header>
<main>
  <div class="stage"><canvas id="c" width="900" height="620"></canvas></div>
  <aside>
    <h2>Reference</h2>
    <img id="ref" alt="reference" />
    <div id="reflink"></div>
    <h2>Studio</h2>
    <div class="tools"><span class="swatch" style="background:#1e293b"></span> ink brush</div>
    <div class="tools"><span class="swatch" style="background:#e11d48"></span> accent brush</div>
    <div id="status" class="tools">ready</div>
  </aside>
</main>
<script>
  const c = document.getElementById("c");
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  const params = new URLSearchParams(location.search);
  document.getElementById("title").textContent = params.get("title") || "";
  const refUrl = params.get("ref") || "";
  const refImg = document.getElementById("ref");
  if (refUrl) { refImg.src = refUrl; document.getElementById("reflink").textContent = refUrl; }
  else { refImg.style.display = "none"; document.getElementById("reflink").textContent = "No reference image"; }
  let down = false, color = "#1e293b", width = 4;
  function pos(e) {
    const r = c.getBoundingClientRect();
    return { x: (e.clientX - r.left) * c.width / r.width, y: (e.clientY - r.top) * c.height / r.height };
  }
  window.__rookiSetBrush = (col, w) => { color = col || color; width = Math.max(1, Math.min(24, Number(w) || width)); };
  window.__rookiClear = () => { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height); };
  c.addEventListener("pointerdown", (e) => {
    down = true; c.setPointerCapture?.(e.pointerId);
    const p = pos(e); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath(); ctx.moveTo(p.x, p.y);
  });
  c.addEventListener("pointermove", (e) => {
    if (!down) return;
    const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke();
  });
  const up = () => { down = false; document.getElementById("status").textContent = "painted"; };
  c.addEventListener("pointerup", up);
  c.addEventListener("pointercancel", up);
</script></body></html>`;

let paintBrowser = null;
let paintHeadless = false;

async function getPaintPage(url) {
  const alive = paintBrowser && paintBrowser.isConnected();
  if (alive) {
    const page = paintBrowser.contexts()[0]?.pages()[0];
    if (page && !page.isClosed()) {
      await page.goto(url, { waitUntil: "load", timeout: 20000 });
      return page;
    }
  }
  try {
    if (!paintHeadless) paintBrowser = await launchChromium({ headless: false, args: ["--window-size=1140,840"] });
    else paintBrowser = await launchChromium({ headless: true });
  } catch (e) {
    /* headed launch can fail on a headless session - keep drawing headless */
    paintHeadless = true;
    paintBrowser = await launchChromium({ headless: true });
  }
  const ctx = await paintBrowser.newContext({ viewport: { width: 1100, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: "load", timeout: 20000 });
  return page;
}

function cleanStrokes(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const s of raw.slice(0, 40)) {
    if (!s || !Array.isArray(s.points)) continue;
    const pts = [];
    for (const p of s.points.slice(0, 60)) {
      let x, y;
      if (Array.isArray(p)) { x = Number(p[0]); y = Number(p[1]); }
      else if (p && typeof p === "object") { x = Number(p.x); y = Number(p.y); }
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      pts.push([Math.max(0, Math.min(100, x)), Math.max(0, Math.min(100, y))]);
    }
    if (pts.length < 2) continue;
    const color = /^#[0-9a-f]{3,8}$/i.test(String(s.color || "")) ? String(s.color) : "#1e293b";
    const width = Math.max(1, Math.min(24, Number(s.width) || 4));
    out.push({ color, width, points: pts });
  }
  return out;
}

async function paintDrawing({ title, ref, strokes }) {
  const clean = cleanStrokes(strokes);
  if (!clean.length) return { ok: false, error: "no valid strokes", drawn: 0 };
  const q = new URLSearchParams();
  if (title) q.set("title", String(title).slice(0, 120));
  if (ref) q.set("ref", String(ref).slice(0, 500));
  const url = `http://127.0.0.1:${PORT}/paint?${q.toString()}`;
  try {
    const page = await getPaintPage(url);
    await page.waitForTimeout(350);
    const box = await page.locator("#c").boundingBox();
    if (!box) return { ok: false, error: "canvas not found", drawn: 0 };
    const toPx = ([nx, ny]) => [box.x + (box.width * nx) / 100, box.y + (box.height * ny) / 100];
    let drawn = 0;
    for (const st of clean) {
      await page.evaluate(([col, w]) => window.__rookiSetBrush?.(col, w), [st.color, st.width]);
      const [x0, y0] = toPx(st.points[0]);
      await page.mouse.move(x0, y0);
      await page.mouse.down();
      for (let i = 1; i < st.points.length; i++) {
        const [x, y] = toPx(st.points[i]);
        await page.mouse.move(x, y, { steps: 3 });
      }
      await page.mouse.up();
      drawn++;
      await page.waitForTimeout(35);
    }
    await page.waitForTimeout(250);
    const shot = await page.screenshot({ type: "jpeg", quality: 82 });
    return { ok: true, drawn, title: title || "", imageDataUrl: `data:image/jpeg;base64,${shot.toString("base64")}` };
  } catch (e) {
    return { ok: false, error: e?.message ?? String(e), drawn: 0 };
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
  "keyboard.type",
  "keyboard.press",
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
        const line = out.trim().replace(/^\uFEFF/, "").split(/\r?\n/).pop();
        if (line && line.startsWith("{")) {
          try {
            /* some UIA element names contain raw control chars - scrub them */
            return resolve(JSON.parse(line.replace(/[\u0000-\u001F]/g, " ")));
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
  if (req.method === "GET" && url.pathname === "/paint") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(PAINT_HTML);
  }
  if (req.method === "POST" && url.pathname === "/paint/draw") {
    let body = "";
    for await (const chunk of req) body += chunk;
    let payload = {};
    try { payload = JSON.parse(body); } catch { /* handled below */ }
    const result = await paintDrawing(payload || {});
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(result));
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