/* ROOKI canonical Location Service
 * Single source of truth for location context across weather, calendar, map, and tools.
 * Persists in localStorage (same pattern as memory.ts). */

export interface LocationContext {
  name: string;           // Display name (e.g., "Chennai, Tamil Nadu, India")
  city: string;           // City name
  region: string;         // State/region
  country: string;        // Country name
  latitude: number;       // Latitude
  longitude: number;      // Longitude
  timezone: string;       // IANA timezone
  source: "explicit" | "device" | "saved" | "event" | "map" | "contextual";
  accuracy?: number;      // meters (device location)
  updatedAt: number;
}

export interface GeocodeResult {
  name: string;
  city: string;
  region: string;
  country: string;
  latitude: number;
  longitude: number;
  timezone: string;
}

const LOCATION_KEY = "rooki.location.v1";
const LOCATION_HISTORY_KEY = "rooki.location.history.v1";
const MAX_HISTORY = 10;

function loadLocation(): LocationContext | null {
  try {
    const raw = localStorage.getItem(LOCATION_KEY);
    return raw ? (JSON.parse(raw) as LocationContext) : null;
  } catch {
    return null;
  }
}

function saveLocation(loc: LocationContext): void {
  localStorage.setItem(LOCATION_KEY, JSON.stringify(loc));
  addToHistory(loc);
}

function loadHistory(): LocationContext[] {
  try {
    const raw = localStorage.getItem(LOCATION_HISTORY_KEY);
    return raw ? (JSON.parse(raw) as LocationContext[]) : [];
  } catch {
    return [];
  }
}

function addToHistory(loc: LocationContext): void {
  const history = loadHistory();
  const filtered = history.filter(h => h.latitude !== loc.latitude || h.longitude !== loc.longitude);
  filtered.unshift(loc);
  localStorage.setItem(LOCATION_HISTORY_KEY, JSON.stringify(filtered.slice(0, MAX_HISTORY)));
}

function clearLocation(): void {
  localStorage.removeItem(LOCATION_KEY);
}

/* ---- Browser Geolocation ---- */

export interface GeolocationResult {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
}

export function getDeviceLocation(): Promise<GeolocationResult> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      reject(new Error("Geolocation not supported"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        timestamp: pos.timestamp,
      }),
      (err) => reject(new Error(err.message)),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  });
}

/* ---- Geocoding: Nominatim proxy/direct + Photon fallback ----
   Packaged Electron loads dist/index.html from file:// so the Vite /nominatim
   proxy does not exist there; direct Nominatim and Photon cover that case. */

const NOMINATIM_BASE = "/nominatim";
const NOMINATIM_ORIGIN = "https://nominatim.openstreetmap.org";
const PHOTON_BASE = "https://photon.komoot.io";

function nominatimToResult(d: any): GeocodeResult {
  return {
    name: d.display_name,
    city: d.address?.city || d.address?.town || d.address?.village || d.address?.county || "",
    region: d.address?.state || d.address?.region || "",
    country: d.address?.country || "",
    latitude: parseFloat(d.lat),
    longitude: parseFloat(d.lon),
    timezone: d.address?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

export function photonToResult(f: any): GeocodeResult {
  const p = f?.properties ?? {};
  const coords = f?.geometry?.coordinates ?? [];
  const nameParts = [p.name, p.street, p.city || p.town || p.village || p.county, p.state, p.country]
    .filter(Boolean)
    .map(String);
  return {
    name: [...new Set(nameParts)].join(", "),
    city: p.city || p.town || p.village || p.county || "",
    region: p.state || "",
    country: p.country || "",
    latitude: Number(coords[1]),
    longitude: Number(coords[0]),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

export async function photonSearch(query: string, limit = 5): Promise<GeocodeResult[]> {
  try {
    const r = await fetch(`${PHOTON_BASE}/api/?q=${encodeURIComponent(query)}&limit=${limit}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return [];
    const j = await r.json();
    const feats: any[] = Array.isArray(j?.features) ? j.features : [];
    return feats
      .map(photonToResult)
      .filter((g) => g.name && Number.isFinite(g.latitude) && Number.isFinite(g.longitude));
  } catch {
    return [];
  }
}

export async function photonReverse(lat: number, lon: number): Promise<GeocodeResult | null> {
  try {
    const r = await fetch(`${PHOTON_BASE}/reverse?lat=${lat}&lon=${lon}&limit=1`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    const f = Array.isArray(j?.features) ? j.features[0] : null;
    if (!f) return null;
    const g = photonToResult(f);
    return g.name ? g : null;
  } catch {
    return null;
  }
}

async function nominatimSearch(query: string): Promise<GeocodeResult[]> {
  const paths = [`${NOMINATIM_BASE}/search?format=json&q=${encodeURIComponent(query)}&limit=5&addressdetails=1`,
    `${NOMINATIM_ORIGIN}/search?format=json&q=${encodeURIComponent(query)}&limit=5&addressdetails=1`];
  for (const url of paths) {
    try {
      const r = await fetch(url, {
        headers: { Accept: "application/json", "Accept-Language": "en" },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) continue;
      const data = await r.json();
      if (Array.isArray(data) && data.length) return data.map(nominatimToResult);
    } catch {
      /* try next source */
    }
  }
  return photonSearch(query);
}

async function nominatimReverse(lat: number, lon: number): Promise<GeocodeResult | null> {
  const paths = [`${NOMINATIM_BASE}/reverse?format=json&lat=${lat}&lon=${lon}&addressdetails=1`,
    `${NOMINATIM_ORIGIN}/reverse?format=json&lat=${lat}&lon=${lon}&addressdetails=1`];
  for (const url of paths) {
    try {
      const r = await fetch(url, {
        headers: { Accept: "application/json", "Accept-Language": "en" },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) continue;
      const d = await r.json();
      if (d?.display_name) {
        const base = nominatimToResult(d);
        return { ...base, latitude: lat, longitude: lon };
      }
    } catch {
      /* try next source */
    }
  }
  const approx = await getApproxLocation();
  if (approx && Math.hypot(approx.latitude - lat, approx.longitude - lon) < 2) {
    return {
      name: [approx.city, approx.country].filter(Boolean).join(", ") || "Your location",
      city: approx.city || "",
      region: "",
      country: approx.country || "",
      latitude: lat,
      longitude: lon,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }
  return photonReverse(lat, lon);
}

/* ---- coarse network fallback when device geolocation is unavailable ---- */

export interface ApproxLocation {
  latitude: number;
  longitude: number;
  city?: string;
  country?: string;
}

export async function getApproxLocation(): Promise<ApproxLocation | null> {
  try {
    const r = await fetch("https://ipwho.is/", { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const d = await r.json();
    const latitude = Number(d?.latitude);
    const longitude = Number(d?.longitude);
    if (!d?.success || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    return { latitude, longitude, city: d.city || "", country: d.country || "" };
  } catch {
    return null;
  }
}

export interface LatLon {
  latitude: number;
  longitude: number;
}

/* pick the route start point: live > saved > map origin */
export function pickRouteOrigin(input: { live?: LatLon | null; saved?: LatLon | null; map?: LatLon | null }): LatLon | null {
  const valid = (p?: LatLon | null): LatLon | null => {
    if (!p) return null;
    const latitude = Number(p.latitude);
    const longitude = Number(p.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (latitude === 0 && longitude === 0) return null;
    return { latitude, longitude };
  };
  return valid(input.live) ?? valid(input.saved) ?? valid(input.map);
}

/* ---- Timezone lookup ---- */

async function lookupTimezone(lat: number, lon: number): Promise<string> {
  try {
    const r = await fetch(`https://api.timezonedb.com/v2.1/get-time-zone?key=demo&format=json&by=position&lat=${lat}&lng=${lon}`);
    if (r.ok) {
      const data = await r.json();
      return data.zoneName || Intl.DateTimeFormat().resolvedOptions().timeZone;
    }
  } catch {}
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/* ---- Location Resolution (Priority-based) ---- */

function resolveSavedLocation(): LocationContext | null {
  return loadLocation();
}

function resolveContextualLocation(): LocationContext | null {
  // Check working memory for active location
  try {
    const raw = localStorage.getItem("rooki.working.v1");
    if (raw) {
      const w = JSON.parse(raw);
      if (w.activeLocation) {
        return {
          name: w.activeLocation,
          city: "",
          region: "",
          country: "",
          latitude: 0,
          longitude: 0,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          source: "contextual",
          updatedAt: Date.now(),
        };
      }
    }
  } catch {}
  return null;
}

async function resolveDeviceLocation(): Promise<LocationContext | null> {
  try {
    const pos = await getDeviceLocation();
    const reverse = await nominatimReverse(pos.latitude, pos.longitude);
    const tz = await lookupTimezone(pos.latitude, pos.longitude);
    if (!reverse) return null;
    return {
      name: reverse.name,
      city: reverse.city,
      region: reverse.region,
      country: reverse.country,
      latitude: pos.latitude,
      longitude: pos.longitude,
      timezone: tz,
      source: "device",
      accuracy: pos.accuracy,
      updatedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

/* ---- Public API ---- */

export async function getCurrentLocation(): Promise<LocationContext | null> {
  // 1. Explicit saved location
  const saved = resolveSavedLocation();
  if (saved) return saved;

  // 2. Contextual (from working memory)
  const contextual = resolveContextualLocation();
  if (contextual) return contextual;

  // 3. Device location (with permission)
  const device = await resolveDeviceLocation();
  if (device) return device;

  return null;
}

/* Live location for the spoken boot brief: device fix first, then coarse
   network estimate, then whatever saved/contextual location exists. */
export async function getLiveLocation(): Promise<LocationContext | null> {
  const device = await Promise.race([
    resolveDeviceLocation(),
    new Promise<null>((res) => setTimeout(() => res(null), 5000)),
  ]);
  if (device) return device;
  const approx = await getApproxLocation();
  if (approx) {
    const rev = await photonReverse(approx.latitude, approx.longitude).catch(() => null);
    const city = rev?.city || approx.city || "";
    const region = rev?.region || "";
    const country = rev?.country || approx.country || "";
    return {
      name: [city, region, country].filter(Boolean).join(", ") || rev?.name || "Your location",
      city,
      region,
      country,
      latitude: approx.latitude,
      longitude: approx.longitude,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      source: "device",
      updatedAt: Date.now(),
    };
  }
  return getCurrentLocation();
}

export async function setLocation(loc: Omit<LocationContext, "updatedAt">): Promise<LocationContext> {
  const full: LocationContext = { ...loc, updatedAt: Date.now() };
  saveLocation(full);
  return full;
}

export async function searchLocation(query: string): Promise<GeocodeResult[]> {
  let res = await nominatimSearch(query);
  if (res.length) return res;
  /* transcription often mangles the spelling ("eiffel towr" → "Eiffel Tower").
     Fall back to a web search to recover the canonical name, then re-geocode. */
  try {
    const { webSearch } = await import("./research");
    const found = await webSearch(`${query} location map`);
    for (const f of found.slice(0, 3)) {
      const candidate = f.name.replace(/\s*[-–|].*$/, "").trim();
      if (candidate.toLowerCase() === query.toLowerCase()) continue;
      const retry = await nominatimSearch(candidate);
      if (retry.length) return retry;
    }
  } catch {
    /* web fallback failed — return the empty result */
  }
  return res;
}

export async function geocodeAddress(address: string): Promise<GeocodeResult | null> {
  const results = await nominatimSearch(address);
  return results[0] || null;
}

export async function reverseGeocode(lat: number, lon: number): Promise<GeocodeResult | null> {
  return nominatimReverse(lat, lon);
}

export function getSavedLocation(): LocationContext | null {
  return loadLocation();
}

export function getLocationHistory(): LocationContext[] {
  return loadHistory();
}

export function clearSavedLocation(): void {
  clearLocation();
}

export function getTimezoneForLocation(lat: number, lon: number): Promise<string> {
  return lookupTimezone(lat, lon);
}

/* ---- Helper: format location for display ---- */

export function formatLocation(loc: LocationContext): string {
  const parts = [loc.city, loc.region, loc.country].filter(Boolean);
  return parts.join(", ") || loc.name;
}

export function formatLocationShort(loc: LocationContext): string {
  const parts = [loc.city, loc.region].filter(Boolean);
  return parts.join(", ") || loc.name;
}