/* Location Intelligence Layer — research-first entity resolution, provider-abstracted
   geocoding/routing/distance. Separate from ROOKI AI pipeline; failures here never
   cascade into "can't reach my brain". Cache lives in localStorage (same key pattern
   as location.ts). OSRM demo server used for routing; replaceable via ROUTE_BASE. */

import { webSearch } from "./research";
import { photonSearch, photonReverse } from "./location";
import { correctSpelling } from "./typo";
import { loadMemories } from "./memory";

export interface ResolvedPlace {
  name: string;
  canonicalName: string;
  address: string;
  locality: string;
  city: string;
  district: string;
  state: string;
  country: string;
  latitude: number;
  longitude: number;
  category: string;
  confidence: number;
  sources: string[];
}

export interface RouteResult {
  distanceMeters: number;
  durationSeconds: number;
  geometry: [number, number][];
  steps: string[];
  bounds: { minLat: number; minLon: number; maxLat: number; maxLon: number };
}

const formatStepDistance = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

/* OSRM step -> Google-maps style maneuver line with road name and distance */
export function formatRouteStep(s: any): string {
  const m = s?.maneuver ?? {};
  const type = String(m.type || "");
  const mod = String(m.modifier || "").replace(/_/g, " ");
  const road = String(s?.name || "").trim();
  let line = "";
  if (type === "depart") line = road ? `Head ${mod || "out"} on ${road}` : "Start";
  else if (type === "arrive") return "Arrive at destination";
  else if (type === "roundabout" || type === "rotary") line = `At roundabout take exit ${m.exit ?? 1}${road ? ` onto ${road}` : ""}`;
  else if (type === "turn" || type === "end of road") line = `Turn ${mod || "ahead"}${road ? ` onto ${road}` : ""}`;
  else if (type === "new name" || type === "continue") line = `Continue ${mod || "ahead"}${road ? ` on ${road}` : ""}`;
  else if (type === "merge") line = `Merge ${mod || "ahead"}${road ? ` onto ${road}` : ""}`;
  else if (type === "fork") line = `Keep ${mod || "ahead"}${road ? ` onto ${road}` : ""}`;
  else if (type === "on ramp" || type === "off ramp") line = `Take the ramp${mod ? ` ${mod}` : ""}${road ? ` onto ${road}` : ""}`;
  else line = [type.replace(/_/g, " "), mod, road ? `onto ${road}` : ""].filter(Boolean).join(" ");
  const d = Number(s?.distance ?? 0);
  line = line.replace(/\s+/g, " ").trim();
  return d > 15 ? `${line} (${formatStepDistance(d)})` : line;
}

export interface GeoCandidate {
  name: string;
  city: string;
  region: string;
  country: string;
  latitude: number;
  longitude: number;
  address: string;
  category: string;
}

const CACHE_KEY = "rooki.locationIntel.cache.v1";
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ROUTE_BASE = "https://router.project-osrm.org/route/v1";
const NOMINATIM_BASE = "/nominatim";

interface CacheEntry {
  ts: number;
  place?: ResolvedPlace;
  candidates?: GeoCandidate[];
  suggested?: ResolvedPlace[];
  route?: RouteResult;
}

function loadCache(): Record<string, CacheEntry> {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveCache(c: Record<string, CacheEntry>) {
  try {
    const pruned: Record<string, CacheEntry> = {};
    const now = Date.now();
    for (const [k, v] of Object.entries(c)) {
      if (now - v.ts < CACHE_TTL_MS) pruned[k] = v;
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(pruned));
  } catch {}
}

function cacheGet<T extends keyof CacheEntry>(key: string, field: T): CacheEntry[T] | undefined {
  const c = loadCache();
  const e = c[key];
  if (!e || Date.now() - e.ts > CACHE_TTL_MS) return undefined;
  return e[field];
}

function cacheSet(key: string, patch: Partial<CacheEntry>) {
  const c = loadCache();
  c[key] = { ...(c[key] || { ts: Date.now() }), ...patch, ts: Date.now() };
  saveCache(c);
}

function haversine(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\u0b80-\u0bff\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function editDist(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function nameScore(a: string, b: string): number {
  const na = normalize(a);
  const nb = normalize(b);
  if (na === nb) return 30;
  if (na.includes(nb) || nb.includes(na)) return 22;
  const tokensA = na.split(" ").filter((t) => t.length > 2);
  const tokensB = nb.split(" ").filter((t) => t.length > 2);
  const hits = tokensA.filter((t) =>
    tokensB.some((tb) => tb === t || tb.includes(t) || t.includes(tb) || (t.length >= 5 && tb.length >= 5 && editDist(t, tb) <= 2))
  ).length;
  let score = Math.min(20, Math.round((hits / Math.max(tokensA.length, 1)) * 20));
  /* STT splits/joins names ("Sivan Malay"/"Seven Malay" vs "Sivanmalai") */
  const ca = na.replace(/\s+/g, "");
  if (score < 20 && ca.length >= 6) {
    for (const tb of tokensB) {
      const ct = tb.replace(/[^a-z0-9]/g, "");
      if (ct.length < 6) continue;
      const maxL = Math.max(ca.length, ct.length);
      const sim = 1 - editDist(ca, ct) / maxL;
      if (sim >= 0.66) score = Math.max(score, Math.round(sim * 26));
    }
  }
  return score;
}

function cityMatch(candidate: GeoCandidate, constraint: string): number {
  if (!constraint) return 0;
  const c = normalize(constraint);
  const fields = [candidate.city, candidate.region, candidate.country].map(normalize);
  if (fields.some((f) => f === c)) return 25;
  if (fields.some((f) => f.includes(c) || c.includes(f))) return 15;
  if (c.length >= 5 && fields.some((f) => f.length >= 5 && editDist(f, c) <= 2)) return 10;
  return 0;
}

export interface ScoredCandidate {
  candidate: GeoCandidate;
  score: number;
}

/* pure, offline-testable ranking: normalized-name + fuzzy city equality,
   weighted toward places whose address actually contains the query */
export function scorePlaceCandidates(
  query: string,
  cityHint: string | undefined,
  candidates: GeoCandidate[]
): ScoredCandidate[] {
  const scored = candidates.map((c) => ({
    candidate: c,
    score:
      nameScore(c.name, query) +
      cityMatch(c, cityHint || "") +
      (c.address.toLowerCase().includes(normalize(query)) ? 10 : 0),
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

interface RememberedPlace {
  name: string;
  city?: string;
  state?: string;
  country?: string;
}

/* Places seen in earlier lookups (cache) or stored in memory, used to undo
   heavy STT spelling garble like "Seven Malay" -> "Sivanmalai". */
function rememberedPlaceList(): RememberedPlace[] {
  const out: RememberedPlace[] = [];
  const push = (raw: any) => {
    const name = String(raw?.name ?? "").trim();
    if (!name) return;
    out.push({
      name: name.split(",").slice(0, 3).join(",").trim(),
      city: String(raw?.city ?? "").trim(),
      state: String(raw?.state ?? "").trim(),
      country: String(raw?.country ?? "").trim(),
    });
  };
  try {
    for (const e of Object.values(loadCache())) {
      if (e.place) push(e.place);
      for (const s of e.suggested || []) push(s);
    }
  } catch {}
  try {
    for (const m of loadMemories()) {
      if (m.meta?.active === "false") continue;
      const mm = /(?:Asked about place:|Favorite place:|Preferred location is)\s*(.+?)(?:\s*\(\s*-?\d+\.\d+|\s*$)/i.exec(String(m.text ?? ""));
      if (mm) push({ name: mm[1].trim() });
    }
  } catch {}
  return out;
}

const REWRITE_STOP = new Set([
  "route", "routes", "direction", "directions", "way", "from", "to", "my", "location",
  "current", "here", "me", "myself", "the", "a", "an", "please", "find", "show", "give",
  "get", "tell", "want", "wanted", "need", "best", "fastest", "shortest", "quickest",
  "west", "east", "north", "south", "drive", "driving", "walk", "walking", "cycling",
  "navigate", "near", "on", "in", "at", "of", "and", "where", "what", "is", "are",
  "for", "with", "map", "maps", "temple",
]);

/* Pure-ish, offline-testable: if the query's place words fuzzy-match a
   remembered place, return the canonical remembered place name + region. */
export function rememberedPlaceRewrite(query: string): string | null {
  const tokens = normalize(query).split(" ").filter((w) => w.length > 1 && !REWRITE_STOP.has(w));
  if (!tokens.length) return null;
  const places = rememberedPlaceList();
  if (!places.length) return null;
  const grams: { str: string; len: number }[] = [];
  for (let n = 1; n <= 3; n++) {
    for (let i = 0; i + n <= tokens.length; i++) {
      const str = tokens.slice(i, i + n).join("");
      if (str.length >= 5) grams.push({ str, len: str.length });
    }
  }
  let best: { p: RememberedPlace; score: number; len: number } | null = null;
  for (const p of places) {
    const targets = [
      ...new Set(
        [p.name, ...p.name.split(/[^A-Za-z0-9]+/)]
          .map((x) => normalize(x).replace(/\s+/g, ""))
          .filter((x) => x.length >= 5)
      ),
    ];
    for (const g of grams) {
      for (const tg of targets) {
        let score = 0;
        if (tg === g.str) score = 1;
        else if (tg.includes(g.str) || g.str.includes(tg)) score = 0.8;
        else if (Math.max(tg.length, g.str.length) >= 7) {
          const sim = 1 - editDist(g.str, tg) / Math.max(tg.length, g.str.length);
          if (sim >= 0.62) score = sim;
        }
        if (score < 0.62) continue;
        if (!best || score > best.score + 0.05 || (Math.abs(score - best.score) <= 0.05 && g.len > best.len)) {
          best = { p, score, len: g.len };
        }
      }
    }
  }
  if (!best) return null;
  const p = best.p;
  return [p.name, p.city, p.state, p.country].filter(Boolean).join(", ");
}

async function nominatimCandidates(query: string): Promise<GeoCandidate[]> {
  const url = `${NOMINATIM_BASE}/search?format=json&q=${encodeURIComponent(query)}&limit=8&addressdetails=1`;
  try {
    const r = await fetch(url, { headers: { Accept: "application/json", "Accept-Language": "en" }, signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const data = await r.json();
      if (Array.isArray(data) && data.length) {
        return data.map((d: any) => ({
          name: d.display_name,
          city: d.address?.city || d.address?.town || d.address?.village || "",
          region: d.address?.state || d.address?.region || "",
          country: d.address?.country || "",
          latitude: parseFloat(d.lat),
          longitude: parseFloat(d.lon),
          address: d.display_name,
          category: d.type || d.class || "",
        }));
      }
    }
  } catch {
    /* fall through to Photon */
  }
  /* packaged build has no Vite /nominatim proxy; Photon needs no key and CORS */
  const photon = await photonSearch(query, 8);
  return photon.map((p) => ({
    name: p.name,
    city: p.city,
    region: p.region,
    country: p.country,
    latitude: p.latitude,
    longitude: p.longitude,
    address: p.name,
    category: "",
  }));
}

/* STT splits one place name into words ("Sivan Malai in Piropur"); geocoders
   recover the real place once a short word chunk is joined ("sivanmalai").
   Tries 2-word chunks first (most place names), then longer chunks. */
export function joinedQueryVariants(query: string): string[] {
  const tokens = normalize(query).split(" ").filter((w) => w.length > 1 && !REWRITE_STOP.has(w));
  if (tokens.length < 2) return [];
  const out: string[] = [];
  const add = (raw: string) => {
    if (raw.length < 5 || raw.length > 24) return;
    if (!out.includes(raw)) out.push(raw);
    if (raw.endsWith("y")) {
      const alt = raw.slice(0, -1) + "i";
      if (!out.includes(alt)) out.push(alt);
    }
  };
  for (let n = 2; n <= Math.min(4, tokens.length); n++) {
    for (let i = 0; i + n <= tokens.length; i++) {
      add(tokens.slice(i, i + n).join(""));
      if (out.length >= 8) return out;
    }
  }
  return out;
}

export async function suggest(query: string, cityHint?: string): Promise<ResolvedPlace[]> {
  query = correctSpelling(query);
  const ck = `suggest:${normalize(query)}:${normalize(cityHint || "")}`;
  const cached = cacheGet(ck, "suggested");
  if (cached) return cached;

  const geoQuery = rememberedPlaceRewrite(query) ?? query;
  const attempts: string[] = [geoQuery];
  const candidates: GeoCandidate[] = [];
  const direct = await nominatimCandidates(geoQuery);
  candidates.push(...direct);

  const directTop = direct.length ? scorePlaceCandidates(geoQuery, cityHint, direct)[0]?.score ?? 0 : 0;
  if (direct.length < 2 || directTop < 30) {
    for (const v of joinedQueryVariants(query)) {
      const got = await nominatimCandidates(v);
      if (!got.length) continue;
      attempts.push(v);
      candidates.push(...got);
      const top = scorePlaceCandidates(v, cityHint, got)[0]?.score ?? 0;
      if (top >= 30) break;
    }
  }

  if (candidates.length < 3 || !cityHint) {
    try {
      const found = await webSearch(`${geoQuery} ${cityHint || ""} address map`);
      for (const f of found.slice(0, 4)) {
        const retry = await nominatimCandidates(f.name.replace(/\s*[--|].*$/, "").trim());
        candidates.push(...retry);
      }
    } catch {}
  }

  if (!candidates.length) return [];

  const best = new Map<GeoCandidate, number>();
  for (const q of attempts) {
    for (const s of scorePlaceCandidates(q, cityHint, candidates)) {
      if (!best.has(s.candidate) || s.score > (best.get(s.candidate) ?? 0)) best.set(s.candidate, s.score);
    }
  }
  const scored = [...best.entries()]
    .map(([candidate, score]) => ({ candidate, score }))
    .sort((a, b) => b.score - a.score);

  const places: ResolvedPlace[] = scored.map(({ candidate: c, score }) => ({
    name: c.name.split(",")[0],
    canonicalName: c.name,
    address: c.address,
    locality: "",
    city: c.city,
    district: "",
    state: c.region,
    country: c.country,
    latitude: c.latitude,
    longitude: c.longitude,
    category: c.category,
    confidence: Math.min(1, score / 60),
    sources: ["nominatim"],
  }));
  cacheSet(ck, { suggested: places });
  return places;
}

export async function resolvePlace(query: string, cityHint?: string): Promise<ResolvedPlace | null> {
  const ck = `resolve:${normalize(query)}:${normalize(cityHint || "")}`;
  const cached = cacheGet(ck, "place");
  if (cached) return cached;

  const list = await suggest(query, cityHint);
  const best = list[0];
  if (!best || best.confidence < 0.25) return null;

  cacheSet(ck, { place: best });
  return best;
}

export async function geocode(query: string): Promise<GeoCandidate[]> {
  const ck = `geo:${normalize(query)}`;
  const cached = cacheGet(ck, "candidates");
  if (cached) return cached;
  const res = await nominatimCandidates(query);
  cacheSet(ck, { candidates: res });
  return res;
}

export async function reverse(lat: number, lon: number): Promise<ResolvedPlace | null> {
  const ck = `rev:${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = cacheGet(ck, "place");
  if (cached) return cached;
  const url = `${NOMINATIM_BASE}/reverse?format=json&lat=${lat}&lon=${lon}&addressdetails=1`;
  let d: any = null;
  try {
    const r = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(6000) });
    if (r.ok) d = await r.json();
  } catch {
    /* fall through */
  }
  if (d?.display_name) {
    const place: ResolvedPlace = {
      name: d.display_name.split(",")[0],
      canonicalName: d.display_name,
      address: d.display_name,
      locality: "",
      city: d.address?.city || d.address?.town || "",
      district: "",
      state: d.address?.state || "",
      country: d.address?.country || "",
      latitude: lat,
      longitude: lon,
      category: d.type || "",
      confidence: 1,
      sources: ["nominatim-reverse"],
    };
    cacheSet(ck, { place });
    return place;
  }
  const rev = await photonReverse(lat, lon);
  if (!rev) return null;
  const place: ResolvedPlace = {
    name: rev.name.split(",")[0],
    canonicalName: rev.name,
    address: rev.name,
    locality: "",
    city: rev.city,
    district: "",
    state: rev.region,
    country: rev.country,
    latitude: lat,
    longitude: lon,
    category: "",
    confidence: 1,
    sources: ["photon-reverse"],
  };
  cacheSet(ck, { place });
  return place;
}

export type TravelMode = "driving" | "walking" | "cycling";

/* OSRM demo serves the `driving` profile; foot/bike may be unavailable on the
   public instance, so keep a driving fallback instead of failing outright. */
export function routeProfiles(mode: TravelMode): string[] {
  if (mode === "walking") return ["foot", "driving"];
  if (mode === "cycling") return ["bike", "driving"];
  return ["driving"];
}

export function haversineMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number }
): number {
  return Math.round(haversine(a, b));
}

export async function route(
  origin: { latitude: number; longitude: number },
  dest: { latitude: number; longitude: number },
  mode: TravelMode = "driving"
): Promise<RouteResult | null> {
  const ck = `route:${mode}:${origin.latitude.toFixed(4)},${origin.longitude.toFixed(4)}:${dest.latitude.toFixed(4)},${dest.longitude.toFixed(4)}`;
  const cached = cacheGet(ck, "route");
  if (cached) return cached;

  for (const profile of routeProfiles(mode)) {
    const url = `${ROUTE_BASE}/${profile}/${origin.longitude},${origin.latitude};${dest.longitude},${dest.latitude}?overview=full&geometries=geojson&steps=true`;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!r.ok) continue;
      const j = await r.json();
      const rt = j.routes?.[0];
      if (!rt) continue;
      const coords: [number, number][] = (rt.geometry?.coordinates || []).map(([lon, lat]: [number, number]) => [lat, lon]);
      const rawSteps: any[] = rt.legs?.[0]?.steps || [];
      const steps: string[] = rawSteps.map(formatRouteStep).filter(Boolean);
      const lons = coords.map((c) => c[1]);
      const lats = coords.map((c) => c[0]);
      if (!coords.length) continue;
      const result: RouteResult = {
        distanceMeters: Math.round(rt.distance),
        durationSeconds: Math.round(rt.duration),
        geometry: coords,
        steps,
        bounds: {
          minLat: Math.min(...lats),
          minLon: Math.min(...lons),
          maxLat: Math.max(...lats),
          maxLon: Math.max(...lons),
        },
      };
      cacheSet(ck, { route: result });
      return result;
    } catch {
      /* try next profile */
    }
  }
  return null;
}

export async function distance(
  origin: { latitude: number; longitude: number },
  dest: { latitude: number; longitude: number },
  mode: TravelMode = "driving"
): Promise<{ straightLineMeters: number; roadMeters?: number; roadSeconds?: number }> {
  const straight = Math.round(haversine(origin, dest));
  const rt = await route(origin, dest, mode);
  return {
    straightLineMeters: straight,
    roadMeters: rt?.distanceMeters,
    roadSeconds: rt?.durationSeconds,
  };
}