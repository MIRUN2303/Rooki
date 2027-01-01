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
  window.__rookiSetBrush = (col, w) => { color = col || color; width = Math.max(1, Math.min(48, Number(w) || width)); };
  window.__rookiClear = () => { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height); };
  window.__rookiSetRef = (dataUrl) => new Promise((resolve) => {
    if (!dataUrl) { refImg.style.display = "none"; resolve(false); return; }
    refImg.onload = () => { refImg.style.display = ""; resolve(true); };
    refImg.onerror = () => resolve(false);
    refImg.src = dataUrl;
  });
  /* Trace the reference image: quantize it into color layers, extract smooth
     marching-squares contour curves for each layer (plus interior contours for
     large fills), and return them as brush strokes in 0..100 canvas space. */
  window.__rookiTraceReference = function () {
    const img = refImg;
    const iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw || !ih) return null;
    const GW = 84;
    const GH = Math.max(24, Math.min(64, Math.round((GW * ih) / iw)));
    const off = document.createElement("canvas");
    off.width = GW; off.height = GH;
    const octx = off.getContext("2d", { willReadFrequently: true });
    octx.drawImage(img, 0, 0, GW, GH);
    let data;
    try { data = octx.getImageData(0, 0, GW, GH).data; } catch (e) { return null; }
    const N = GW * GH;
    const buckets = new Map();
    for (let i = 0; i < N; i++) {
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], a = data[i * 4 + 3];
      if (a < 40) continue;
      if (r > 236 && g > 236 && b > 236) continue;
      const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      let e = buckets.get(key);
      if (!e) { e = [0, 0, 0, 0]; buckets.set(key, e); }
      e[0] += r; e[1] += g; e[2] += b; e[3]++;
    }
    const rawPal = [];
    buckets.forEach(function (e) { if (e[3] >= Math.max(3, N / 500)) rawPal.push([e[0] / e[3], e[1] / e[3], e[2] / e[3], e[3]]); });
    rawPal.sort(function (a, b) { return b[3] - a[3]; });
    const pal = [];
    for (const c of rawPal) {
      let merged = false;
      for (const m of pal) {
        if (Math.hypot(m[0] - c[0], m[1] - c[1], m[2] - c[2]) < 52) {
          const tot = m[3] + c[3];
          m[0] = (m[0] * m[3] + c[0] * c[3]) / tot;
          m[1] = (m[1] * m[3] + c[1] * c[3]) / tot;
          m[2] = (m[2] * m[3] + c[2] * c[3]) / tot;
          m[3] = tot;
          merged = true;
          break;
        }
      }
      if (!merged) pal.push(c.slice());
      if (pal.length >= 9) break;
    }
    if (!pal.length) return null;
    const cidx = new Int16Array(N).fill(-1);
    const bg = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], a = data[i * 4 + 3];
      if (a < 40 || (r > 236 && g > 236 && b > 236)) { bg[i] = 1; continue; }
      let best = 0, bd = Infinity;
      for (let k = 0; k < pal.length; k++) {
        const dr = r - pal[k][0], dg = g - pal[k][1], db = b - pal[k][2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bd) { bd = d; best = k; }
      }
      cidx[i] = best;
    }
    const cw = c.width, ch = c.height;
    const scale = Math.min(cw / iw, ch / ih);
    const dw = iw * scale, dh = ih * scale;
    const ox = (cw - dw) / 2, oy = (ch - dh) / 2;
    const mapX = function (gx) { return ((ox + (gx / GW) * dw) / cw) * 100; };
    const mapY = function (gy) { return ((oy + (gy / GH) * dh) / ch) * 100; };
    function toHex(col) {
      return "#" + [0, 1, 2].map(function (i) {
        const v = Math.max(0, Math.min(255, Math.round(col[i])));
        return (v < 16 ? "0" : "") + v.toString(16);
      }).join("");
    }
    function blurredMask(ci) {
      const m = new Float32Array(N);
      for (let i = 0; i < N; i++) m[i] = cidx[i] === ci ? 1 : 0;
      const out = new Float32Array(N);
      for (let y = 0; y < GH; y++) {
        for (let x = 0; x < GW; x++) {
          let s = 0, cnt = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx, yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= GW || yy >= GH) continue;
              s += m[yy * GW + xx]; cnt++;
            }
          }
          out[y * GW + x] = s / cnt;
        }
      }
      return out;
    }
    function march(vals, iso) {
      const at = function (x, y) { return x < 0 || y < 0 || x >= GW || y >= GH ? 0 : vals[y * GW + x]; };
      const segs = [];
      for (let y = 0; y < GH - 1; y++) {
        for (let x = 0; x < GW - 1; x++) {
          const a = at(x, y), b = at(x + 1, y), cc = at(x + 1, y + 1), d = at(x, y + 1);
          const idx = (a >= iso ? 1 : 0) | (b >= iso ? 2 : 0) | (cc >= iso ? 4 : 0) | (d >= iso ? 8 : 0);
          if (idx === 0 || idx === 15) continue;
          const top = [x + (iso - a) / ((b - a) || 1e-9), y];
          const right = [x + 1, y + (iso - b) / ((cc - b) || 1e-9)];
          const bottom = [x + (iso - d) / ((cc - d) || 1e-9), y + 1];
          const left = [x, y + (iso - a) / ((d - a) || 1e-9)];
          const push = function (p, q) { segs.push([p, q]); };
          switch (idx) {
            case 1: case 14: push(left, top); break;
            case 2: case 13: push(top, right); break;
            case 3: case 12: push(left, right); break;
            case 4: case 11: push(right, bottom); break;
            case 5: push(left, top); push(right, bottom); break;
            case 6: case 9: push(top, bottom); break;
            case 7: case 8: push(left, bottom); break;
            case 10: push(left, bottom); push(top, right); break;
          }
        }
      }
      return link(segs);
    }
    function keyOf(p) { return Math.round(p[0] * 1000) + "," + Math.round(p[1] * 1000); }
    function link(segs) {
      const adj = new Map();
      for (let i = 0; i < segs.length; i++) {
        const k1 = keyOf(segs[i][0]), k2 = keyOf(segs[i][1]);
        if (!adj.has(k1)) adj.set(k1, []);
        if (!adj.has(k2)) adj.set(k2, []);
        adj.get(k1).push(i); adj.get(k2).push(i);
      }
      const used = new Array(segs.length).fill(false);
      const lines = [];
      function other(i, k) { return keyOf(segs[i][0]) === k ? segs[i][1] : segs[i][0]; }
      for (let i = 0; i < segs.length; i++) {
        if (used[i]) continue;
        used[i] = true;
        const line = [segs[i][0], segs[i][1]];
        let closed = false;
        for (let pass = 0; pass < 2 && !closed; pass++) {
          for (let guard = 0; guard < segs.length + 2; guard++) {
            const end = pass === 0 ? line[0] : line[line.length - 1];
            const k = keyOf(end);
            const cands = adj.get(k) || [];
            let next = -1;
            for (let j = 0; j < cands.length; j++) if (!used[cands[j]]) { next = cands[j]; break; }
            if (next < 0) break;
            used[next] = true;
            const pt = other(next, k);
            if (pass === 0) line.unshift(pt); else line.push(pt);
            if (keyOf(pt) === keyOf(pass === 0 ? line[line.length - 1] : line[0])) { closed = true; break; }
          }
        }
        lines.push({ pts: line, closed: closed });
      }
      return lines;
    }
    function smoothLine(pts, closed, samples) {
      let p = pts;
      if (p.length > 26) {
        const step = Math.ceil(p.length / 26);
        const th = [];
        for (let i = 0; i < p.length; i += step) th.push(p[i]);
        if (!closed) th.push(p[p.length - 1]);
        p = th;
      }
      const n = p.length;
      if (n < 2) return p;
      const get = function (i) {
        if (closed) return p[((i % n) + n) % n];
        return p[Math.max(0, Math.min(n - 1, i))];
      };
      const out = [];
      const segCount = closed ? n : n - 1;
      for (let i = 0; i < segCount; i++) {
        const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
        for (let s = 0; s < samples; s++) {
          const t = s / samples, t2 = t * t, t3 = t2 * t;
          out.push([
            0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
            0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
          ]);
        }
      }
      out.push(closed ? out[0] : p[n - 1]);
      return out;
    }
    const strokes = [];
    let totalPts = 0;
    for (let ci = 0; ci < pal.length && strokes.length < 150; ci++) {
      const cov = pal[ci][3] / N;
      const vals = blurredMask(ci);
      const levels = cov > 0.045 ? [0.5, 0.24, 0.76] : [0.5];
      const col = toHex(pal[ci]);
      const width = cov > 0.045 ? 3 + Math.min(5, cov * 26) : 2.6 + Math.min(2.5, cov * 60);
      for (let li = 0; li < levels.length; li++) {
        const lines = march(vals, levels[li]);
        for (let ln = 0; ln < lines.length; ln++) {
          const line = lines[ln];
          if (line.pts.length < 2) continue;
          const pts = smoothLine(line.pts, line.closed, 2);
          if (pts.length < 2) continue;
          const mapped = [];
          for (let pi = 0; pi < pts.length; pi++) {
            mapped.push([Math.round(mapX(pts[pi][0]) * 10) / 10, Math.round(mapY(pts[pi][1]) * 10) / 10]);
          }
          strokes.push({ color: col, width: Math.round(width * 10) / 10, points: mapped });
          totalPts += mapped.length;
          if (strokes.length >= 150 || totalPts > 6500) return strokes;
        }
      }
    }
    return strokes;
  };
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

function cleanStrokes(raw, maxStrokes = 40, maxPoints = 60) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const s of raw.slice(0, maxStrokes)) {
    if (!s || !Array.isArray(s.points)) continue;
    const pts = [];
    for (const p of s.points.slice(0, maxPoints)) {
      let x, y;
      if (Array.isArray(p)) { x = Number(p[0]); y = Number(p[1]); }
      else if (p && typeof p === "object") { x = Number(p.x); y = Number(p.y); }
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      pts.push([Math.max(0, Math.min(100, x)), Math.max(0, Math.min(100, y))]);
    }
    if (pts.length < 2) continue;
    const color = /^#[0-9a-f]{3,8}$/i.test(String(s.color || "")) ? String(s.color) : "#1e293b";
    const width = Math.max(1, Math.min(48, Number(s.width) || 4));
    out.push({ color, width, points: pts });
  }
  return out;
}

/* Catmull-Rom densify so coarse LLM polylines are painted as smooth curves
   instead of straight strips. */
function smoothPoints(pts, samples = 4, closed = false) {
  const n = pts.length;
  if (n < 2) return pts;
  const get = (i) => {
    if (closed) return pts[((i % n) + n) % n];
    return pts[Math.max(0, Math.min(n - 1, i))];
  };
  const out = [];
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    for (let s = 0; s < samples; s++) {
      const t = s / samples, t2 = t * t, t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  out.push(closed ? out[0] : pts[n - 1]);
  return out.map(([x, y]) => [Math.max(0, Math.min(100, x)), Math.max(0, Math.min(100, y))]);
}

async function fetchRefDataUrl(ref) {
  const src = String(ref || "").trim();
  if (!src) return null;
  if (/^data:image\//i.test(src)) return src.length <= 8000000 ? src : null;
  if (!/^https?:\/\//i.test(src)) return null;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15000);
    const res = await fetch(src, {
      signal: ctl.signal,
      headers: { "User-Agent": "Mozilla/5.0 ROOKI-Paint", Accept: "image/*,*/*;q=0.8" },
    }).finally(() => clearTimeout(timer));
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
    if (!/^image\//i.test(type)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 6000000) return null;
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

async function paintDrawing({ title, ref, strokes }) {
  const q = new URLSearchParams();
  if (title) q.set("title", String(title).slice(0, 120));
  const url = `http://127.0.0.1:${PORT}/paint?${q.toString()}`;
  try {
    const page = await getPaintPage(url);
    await page.waitForTimeout(250);
    let traced = [];
    const refData = await fetchRefDataUrl(ref);
    if (refData) {
      const loaded = await page.evaluate((u) => window.__rookiSetRef?.(u), refData);
      if (loaded) {
        await page.waitForTimeout(120);
        const raw = await page.evaluate(() => window.__rookiTraceReference?.() ?? null);
        if (Array.isArray(raw)) traced = cleanStrokes(raw, 160, 140);
      }
    }
    const useTraced = traced.length >= 4;
    const clean = useTraced
      ? traced
      : cleanStrokes(strokes).map((st) => ({
          ...st,
          points: smoothPoints(st.points, 4, false),
        }));
    if (!clean.length) return { ok: false, error: "no valid strokes", drawn: 0 };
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
        await page.mouse.move(x, y, { steps: 1 });
      }
      await page.mouse.up();
      drawn++;
      await page.waitForTimeout(useTraced ? 4 : 14);
    }
    await page.waitForTimeout(200);
    const shot = await page.screenshot({ type: "jpeg", quality: 82 });
    return {
      ok: true,
      drawn,
      traced: useTraced,
      title: title || "",
      imageDataUrl: `data:image/jpeg;base64,${shot.toString("base64")}`,
    };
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
  "whatsapp.send",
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

const DEBUG_LOG = [];
const DEBUG_MAX = 500;
function pushDebug(ev) {
  if (!ev || typeof ev !== "object") return;
  const item = {
    ts: Number(ev.ts) || Date.now(),
    cat: String(ev.cat ?? "log").slice(0, 40),
    msg: String(ev.msg ?? "").slice(0, 500),
    ...(ev.detail ? { detail: String(ev.detail).slice(0, 1800) } : {}),
  };
  DEBUG_LOG.push(item);
  if (DEBUG_LOG.length > DEBUG_MAX) DEBUG_LOG.splice(0, DEBUG_LOG.length - DEBUG_MAX);
}

createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.end();
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/ping") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, port: PORT }));
  }
  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, port: PORT }));
  }
  if (req.method === "POST" && url.pathname === "/debug") {
    let body = "";
    for await (const chunk of req) body += chunk;
    try {
      pushDebug(JSON.parse(body));
    } catch {
      /* ignore malformed debug event */
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (req.method === "GET" && url.pathname === "/debug") {
    const limit = Math.max(1, Math.min(DEBUG_MAX, Number(url.searchParams.get("limit")) || 120));
    const since = Number(url.searchParams.get("since")) || 0;
    const events = DEBUG_LOG.filter((e) => e.ts > since).slice(-limit);
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, count: events.length, events }));
  }
  if (req.method === "DELETE" && url.pathname === "/debug") {
    DEBUG_LOG.length = 0;
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true }));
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
  pushDebug({
    ts: Date.now(),
    cat: "agent",
    msg: `${tool} ${result.ok ? "ok" : "failed"} (${result.ms}ms)`,
    detail: result.ok
      ? `${result.summary ?? ""}${result.verified === true ? " [verified]" : result.verified === false ? " [unverified]" : ""}`
      : String(result.error ?? "failed"),
  });
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(result));
}).listen(PORT, "127.0.0.1", () => {
  console.log(`ROOKI agent bridge listening on http://127.0.0.1:${PORT}`);
});