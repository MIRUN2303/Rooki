/* ROOKI canonical Location Service
 * Single source of truth for location context across weather, calendar, map,
 * tools, boot greeting and settings diagnostics.
 *
 * Providers (in order):
 *  1. Electron desktop: native Windows WinRT Geolocator via preload IPC
 *     (Electron's Chromium geolocation network service fails on Windows).
 *  2. Browser: navigator.geolocation.getCurrentPosition with a fresh, accurate fix.
 *  3. Explicitly marked IP-based approximation only when device location fails
 *     and the caller allows it. Never silently substituted for a device fix.
 */

import { correctSpelling, editDistance } from "./typo";

export interface LocationContext {
  name: string;           // Display name (e.g., "Tiruppur, Tamil Nadu, India")
  city: string;           // City / town
  region: string;         // State / region
  country: string;        // Country name
  latitude: number;       // Latitude
  longitude: number;      // Longitude
  timezone: string;       // IANA timezone
  source: "explicit" | "device" | "saved" | "event" | "map" | "contextual" | "ip";
  accuracy?: number;      // meters (only when provider reports one)
  updatedAt: number;
  locality?: string;      // Neighbourhood / suburb / village
  district?: string;
  postalCode?: string;
  street?: string;        // Road / street name from reverse geocoding
  approximate?: boolean;  // true only for coarse network/IP fallback
  provider?: string;      // windows-native | browser-gps | ip-approx | saved | ...
}

export interface GeocodeResult {
  name: string;
  city: string;
  region: string;
  country: string;
  latitude: number;
  longitude: number;
  timezone: string;
  locality?: string;
  district?: string;
  postalCode?: string;
  street?: string;
}

const LOCATION_KEY = "rooki.location.v1";
const LOCATION_HISTORY_KEY = "rooki.location.history.v1";
const LOCATION_STATE_KEY = "rooki.location.state.v1";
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
  const filtered = history.filter((h) => h.latitude !== loc.latitude || h.longitude !== loc.longitude);
  filtered.unshift(loc);
  localStorage.setItem(LOCATION_HISTORY_KEY, JSON.stringify(filtered.slice(0, MAX_HISTORY)));
}

function clearLocation(): void {
  localStorage.removeItem(LOCATION_KEY);
}

/* ---- Device geolocation ---- */

export type LocationErrorKind =
  | "denied"
  | "unavailable"
  | "timeout"
  | "unsupported"
  | "stale"
  | "inaccurate"
  | "provider";

export type LocationPermission = "granted" | "denied" | "prompt" | "unsupported" | "unknown";
export type LocationStatus = "idle" | "searching" | "active" | "failed";

export class LocationServiceError extends Error {
  kind: LocationErrorKind;
  permission?: LocationPermission;

  constructor(kind: LocationErrorKind, message: string, permission?: LocationPermission) {
    super(message);
    this.name = "LocationServiceError";
    this.kind = kind;
    this.permission = permission;
  }
}

export interface GeolocationResult {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
  provider: "windows-native" | "browser-gps";
  approximate: false;
  permission?: LocationPermission;
  positionSource?: string;
}

export const GEO_TIMEOUT_MS = 18000;
export const MAX_ACCURACY_M = 5000;
export const MAX_FIX_AGE_MS = 120000;
const GEOCODE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/* Reject stale, (0,0), out-of-range or excessively inaccurate fixes. */
export function isFreshFix(
  fix: { latitude: number; longitude: number; accuracy?: number; timestamp: number } | null | undefined,
  now = Date.now(),
  maxAgeMs = MAX_FIX_AGE_MS,
  maxAccuracyM = MAX_ACCURACY_M
): boolean {
  if (!fix) return false;
  const { latitude, longitude, accuracy, timestamp } = fix;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return false;
  if (Math.abs(latitude) < 1e-6 && Math.abs(longitude) < 1e-6) return false;
  if (!Number.isFinite(accuracy as number) || (accuracy as number) <= 0) return false;
  if ((accuracy as number) > maxAccuracyM) return false;
  if (!Number.isFinite(timestamp)) return false;
  if (now - timestamp > maxAgeMs) return false;
  if (timestamp - now > 60000) return false;
  return true;
}

export function mapNativePermission(raw?: string): LocationPermission {
  const v = String(raw ?? "").toLowerCase();
  if (v === "allowed" || v === "granted") return "granted";
  if (v === "denied") return "denied";
  if (v === "unspecified" || v === "prompt") return "prompt";
  if (v === "unsupported") return "unsupported";
  return "unknown";
}

export function nativeErrorKind(code?: string): LocationErrorKind {
  const v = String(code ?? "").toLowerCase();
  if (/permission|denied|unauthor/.test(v)) return "denied";
  if (/timeout/.test(v)) return "timeout";
  if (/unsupported|platform/.test(v)) return "unsupported";
  return "unavailable";
}

export function nativeErrorText(code?: string, fallback?: string): string {
  const kind = nativeErrorKind(code);
  if (kind === "denied") {
    return "Location permission was denied. Enable Location access for desktop apps in Windows Settings > Privacy & security > Location.";
  }
  if (kind === "timeout") return "The location request timed out.";
  if (kind === "unsupported") return "Native device location is not available on this system.";
  if (/device_disabled/.test(String(code ?? ""))) {
    return "Windows location services are turned off. Turn on Location services in Windows Settings.";
  }
  return fallback || "The system could not determine your location right now.";
}

export function browserErrorKind(code?: number): LocationErrorKind {
  if (code === 1) return "denied";
  if (code === 3) return "timeout";
  if (code === 2) return "unavailable";
  return "unavailable";
}

export function browserErrorText(code?: number, fallback?: string): string {
  if (code === 1) {
    return "Location permission was denied. Allow location for ROOKI in the browser/OS settings.";
  }
  if (code === 2) {
    return "Location is unavailable. Check that Windows location services and Wi-Fi are enabled.";
  }
  if (code === 3) return "The location request timed out.";
  return fallback || "The browser could not determine your location.";
}

async function getNativeDeviceLocation(): Promise<GeolocationResult> {
  const bridge = window.rookiDesktop?.getNativeLocation;
  if (typeof bridge !== "function") {
    throw new LocationServiceError("unsupported", "Native location bridge is unavailable.");
  }
  let r: NativeLocationResult | null = null;
  try {
    r = await Promise.race([
      bridge(),
      new Promise<NativeLocationResult>((res) =>
        setTimeout(() => res({ ok: false, error: "timeout", message: "The location request timed out." }), GEO_TIMEOUT_MS + 1000)
      ),
    ]);
  } catch (e) {
    throw new LocationServiceError("provider", e instanceof Error ? e.message : String(e));
  }
  const permission = mapNativePermission(r?.permission);
  if (!r || !r.ok) {
    const kind = nativeErrorKind(r?.error);
    throw new LocationServiceError(kind, nativeErrorText(r?.error, r?.message), permission);
  }
  const accuracy = Number(r.accuracy);
  const fix: GeolocationResult = {
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    accuracy: Number.isFinite(accuracy) && accuracy > 0 ? accuracy : NaN,
    timestamp: typeof r.timestamp === "number" && r.timestamp > 0 ? r.timestamp : Date.now(),
    provider: "windows-native",
    approximate: false,
    permission: "granted",
    positionSource: r.positionSource,
  };
  if (!Number.isFinite(fix.accuracy) || fix.accuracy > MAX_ACCURACY_M) {
    throw new LocationServiceError(
      "inaccurate",
      `The device location fix was too inaccurate (${Number.isFinite(fix.accuracy) ? Math.round(fix.accuracy) : "unknown"} m).`,
      permission
    );
  }
  if (!isFreshFix(fix)) {
    throw new LocationServiceError("stale", "The device location fix was stale. Try refreshing.", permission);
  }
  return fix;
}

function getBrowserDeviceLocation(): Promise<GeolocationResult> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      reject(new LocationServiceError("unsupported", "This device does not support geolocation.", "unsupported"));
      return;
    }
    if (typeof window !== "undefined" && window.isSecureContext === false) {
      reject(new LocationServiceError("unsupported", "Geolocation requires a secure context (https or localhost).", "unsupported"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const fix: GeolocationResult = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          timestamp: pos.timestamp || Date.now(),
          provider: "browser-gps",
          approximate: false,
          permission: "granted",
        };
        if (!isFreshFix(fix)) {
          reject(
            new LocationServiceError(
              fix.accuracy > MAX_ACCURACY_M ? "inaccurate" : "stale",
              fix.accuracy > MAX_ACCURACY_M
                ? `The browser location fix was too inaccurate (${Math.round(fix.accuracy)} m).`
                : "The browser location fix was stale. Try refreshing.",
              "granted"
            )
          );
          return;
        }
        resolve(fix);
      },
      (err) => {
        const kind = browserErrorKind(err?.code);
        reject(
          new LocationServiceError(
            kind,
            browserErrorText(err?.code, err?.message),
            kind === "denied" ? "denied" : undefined
          )
        );
      },
      { enableHighAccuracy: true, timeout: GEO_TIMEOUT_MS, maximumAge: 0 }
    );
  });
}

/* Native first in Electron; browser geolocation in a plain browser. */
export async function getDeviceLocation(): Promise<GeolocationResult> {
  const hasNative =
    typeof window !== "undefined" && typeof window.rookiDesktop?.getNativeLocation === "function";
  if (hasNative) return getNativeDeviceLocation();
  return getBrowserDeviceLocation();
}

/* ---- Geocoding: Nominatim proxy/direct + Photon fallback ---- */

const NOMINATIM_BASE = "/nominatim";
const NOMINATIM_ORIGIN = "https://nominatim.openstreetmap.org";
const PHOTON_BASE = "https://photon.komoot.io";
const GEO_HEADERS = { Accept: "application/json", "Accept-Language": "en" };

export function nominatimToResult(d: any, lat?: number, lon?: number): GeocodeResult {
  const a = d?.address ?? {};
  return {
    name: String(d?.display_name ?? ""),
    city: a.city || a.town || a.village || a.municipality || a.state_district || a.county || "",
    region: a.state || a.region || "",
    country: a.country || "",
    locality: a.neighbourhood || a.suburb || a.quarter || a.hamlet || "",
    district: a.state_district || a.county || a.city_district || "",
    postalCode: a.postcode || "",
    street: a.road || a.pedestrian || a.footway || a.cycleway || a.path || "",
    latitude: lat ?? parseFloat(d?.lat),
    longitude: lon ?? parseFloat(d?.lon),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

export function photonToResult(f: any): GeocodeResult {
  const p = f?.properties ?? {};
  const coords = f?.geometry?.coordinates ?? [];
  const locality = p.locality || p.suburb || p.neighbourhood || p.hamlet || "";
  const district = p.district || p.county || "";
  const city = p.city || p.town || p.village || p.municipality || p.district || p.county || "";
  const nameParts = [p.name, p.street, locality, city, p.state, p.country]
    .filter(Boolean)
    .map(String);
  return {
    name: [...new Set(nameParts)].join(", "),
    city,
    region: p.state || "",
    country: p.country || "",
    locality,
    district,
    postalCode: p.postcode || "",
    street: p.street || "",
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
    const result = { ...g, latitude: lat, longitude: lon };
    return result.name ? result : null;
  } catch {
    return null;
  }
}

async function nominatimSearch(query: string): Promise<GeocodeResult[]> {
  const paths = [
    `${NOMINATIM_BASE}/search?format=json&q=${encodeURIComponent(query)}&limit=5&addressdetails=1`,
    `${NOMINATIM_ORIGIN}/search?format=json&q=${encodeURIComponent(query)}&limit=5&addressdetails=1`,
  ];
  for (const url of paths) {
    try {
      const r = await fetch(url, { headers: GEO_HEADERS, signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const data = await r.json();
      if (Array.isArray(data) && data.length) return data.map((d: any) => nominatimToResult(d));
    } catch {
      /* try next source */
    }
  }
  return photonSearch(query);
}

async function nominatimReverse(lat: number, lon: number): Promise<GeocodeResult | null> {
  const params = `format=json&lat=${lat}&lon=${lon}&addressdetails=1&zoom=18`;
  const paths = [`${NOMINATIM_BASE}/reverse?${params}`, `${NOMINATIM_ORIGIN}/reverse?${params}`];
  for (const url of paths) {
    try {
      const r = await fetch(url, { headers: GEO_HEADERS, signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const d = await r.json();
      if (d?.display_name) return nominatimToResult(d, lat, lon);
    } catch {
      /* try next source */
    }
  }
  /* No IP/approximate substitution here: address must come from these coords. */
  return photonReverse(lat, lon);
}

/* ---- Reverse geocode cache (rounded grid ~110 m, 24 h) ---- */

const reverseCache = new Map<string, { at: number; value: GeocodeResult | null }>();

async function reverseGeocodeCached(lat: number, lon: number): Promise<GeocodeResult | null> {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const hit = reverseCache.get(key);
  const ttl = hit && hit.value ? GEOCODE_CACHE_TTL_MS : 60000;
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = await reverseGeocode(lat, lon).catch(() => null);
  reverseCache.set(key, { at: Date.now(), value });
  return value;
}

/* ---- Coarse network fallback (clearly marked approximate) ---- */

export interface ApproxLocation {
  latitude: number;
  longitude: number;
  city?: string;
  region?: string;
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
    return {
      latitude,
      longitude,
      city: d.city || "",
      region: d.region || "",
      country: d.country || "",
    };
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

/* ---- Reusable fresh-location snapshot service ---- */

export interface LocationSnapshot {
  status: LocationStatus;
  permission: LocationPermission;
  location: LocationContext | null;
  error: string | null;
  errorKind: LocationErrorKind | null;
  updatedAt: number | null;
  provider: string | null;
  positionSource: string | null;
}

const EMPTY_SNAPSHOT: LocationSnapshot = {
  status: "idle",
  permission: "unknown",
  location: null,
  error: null,
  errorKind: null,
  updatedAt: null,
  provider: null,
  positionSource: null,
};

function loadPersistedSnapshot(): LocationSnapshot {
  try {
    const raw = localStorage.getItem(LOCATION_STATE_KEY);
    if (!raw) return { ...EMPTY_SNAPSHOT };
    const parsed = JSON.parse(raw) as Partial<LocationSnapshot>;
    if (!parsed || typeof parsed !== "object") return { ...EMPTY_SNAPSHOT };
    /* Never treat previously stored coordinates as current: keep only the
       last permission answer; a fresh detection fills the rest. */
    return { ...EMPTY_SNAPSHOT, permission: parsed.permission ?? "unknown" };
  } catch {
    return { ...EMPTY_SNAPSHOT };
  }
}

let snapshot: LocationSnapshot = loadPersistedSnapshot();
const listeners = new Set<(s: LocationSnapshot) => void>();
let inflight: Promise<LocationSnapshot> | null = null;

function commit(next: LocationSnapshot): LocationSnapshot {
  snapshot = next;
  try {
    localStorage.setItem(LOCATION_STATE_KEY, JSON.stringify(next));
  } catch {
    /* storage full/unavailable */
  }
  for (const cb of listeners) {
    try {
      cb(next);
    } catch {
      /* listener failed */
    }
  }
  return next;
}

function setSnapshotState(patch: Partial<LocationSnapshot>): void {
  commit({ ...snapshot, ...patch });
}

export function getLocationSnapshot(): LocationSnapshot {
  return snapshot;
}

export function onLocationChange(cb: (s: LocationSnapshot) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export async function queryLocationPermission(): Promise<LocationPermission> {
  if (typeof navigator === "undefined") return "unsupported";
  const hasNative =
    typeof window !== "undefined" && typeof window.rookiDesktop?.getNativeLocation === "function";
  if (hasNative) {
    return snapshot.permission === "unknown" ? "prompt" : snapshot.permission;
  }
  if (!("geolocation" in navigator)) return "unsupported";
  try {
    const perms = navigator.permissions;
    if (!perms?.query) return "prompt";
    const st = await perms.query({ name: "geolocation" as PermissionName });
    return st.state === "granted" ? "granted" : st.state === "denied" ? "denied" : "prompt";
  } catch {
    return "prompt";
  }
}

function contextFromFix(fix: GeolocationResult, rev: GeocodeResult | null): LocationContext {
  return {
    name: rev?.name || `${fix.latitude.toFixed(4)}, ${fix.longitude.toFixed(4)}`,
    city: rev?.city || "",
    region: rev?.region || "",
    country: rev?.country || "",
    locality: rev?.locality || "",
    district: rev?.district || "",
    postalCode: rev?.postalCode || "",
    street: rev?.street || "",
    latitude: fix.latitude,
    longitude: fix.longitude,
    timezone: rev?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    source: "device",
    accuracy: Math.round(fix.accuracy),
    provider: fix.provider,
    approximate: false,
    updatedAt: Date.now(),
  };
}

async function contextFromApprox(approx: ApproxLocation): Promise<LocationContext> {
  const rev = await reverseGeocodeCached(approx.latitude, approx.longitude).catch(() => null);
  const city = rev?.city || approx.city || "";
  const region = rev?.region || approx.region || "";
  const country = rev?.country || approx.country || "";
  return {
    name: [city, region, country].filter(Boolean).join(", ") || "Approximate network location",
    city,
    region,
    country,
    locality: rev?.locality || "",
    district: rev?.district || "",
    postalCode: rev?.postalCode || "",
    street: rev?.street || "",
    latitude: approx.latitude,
    longitude: approx.longitude,
    timezone: rev?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    source: "ip",
    provider: "ip-approx",
    approximate: true,
    updatedAt: Date.now(),
  };
}

export interface RefreshLocationOptions {
  allowApprox?: boolean;
  force?: boolean;
}

async function doRefresh(opts: RefreshLocationOptions = {}): Promise<LocationSnapshot> {
  const allowApprox = opts.allowApprox !== false;
  let permission = await queryLocationPermission();
  setSnapshotState({ status: "searching", permission, error: null, errorKind: null });

  let fix: GeolocationResult | null = null;
  let deviceErr: LocationServiceError | null = null;
  try {
    fix = await getDeviceLocation();
  } catch (e) {
    deviceErr =
      e instanceof LocationServiceError
        ? e
        : new LocationServiceError("unavailable", e instanceof Error ? e.message : String(e));
    if (deviceErr.permission) permission = deviceErr.permission;
  }

  if (fix) {
    const rev = await reverseGeocodeCached(fix.latitude, fix.longitude).catch(() => null);
    const loc = contextFromFix(fix, rev);
    return commit({
      status: "active",
      permission: "granted",
      location: loc,
      error: null,
      errorKind: null,
      updatedAt: Date.now(),
      provider: fix.provider,
      positionSource: fix.positionSource ?? null,
    });
  }

  const err = deviceErr ?? new LocationServiceError("unavailable", "The system could not determine your location.");
  if (allowApprox) {
    const approx = await getApproxLocation();
    if (approx) {
      const loc = await contextFromApprox(approx);
      return commit({
        status: "active",
        permission,
        location: loc,
        error: err.message,
        errorKind: err.kind,
        updatedAt: Date.now(),
        provider: "ip-approx",
        positionSource: "IP",
      });
    }
  }

  return commit({
    status: "failed",
    permission,
    location: null,
    error: err.message,
    errorKind: err.kind,
    updatedAt: null,
    provider: null,
    positionSource: null,
  });
}

/* Fresh location retrieval. Concurrent callers share the same request. */
export function refreshLocation(opts: RefreshLocationOptions = {}): Promise<LocationSnapshot> {
  if (inflight && !opts.force) return inflight;
  const p = doRefresh(opts).finally(() => {
    if (inflight === p) inflight = null;
  });
  inflight = p;
  return p;
}

/* Seed the shared snapshot from the main-process prefetch that started while
   the loading screen was still on screen, so the welcome popup paints with
   live location/address immediately. */
export function primePrefetchedLocation(
  pre: NonNullable<BootPrefetchResult["location"]>,
  address?: BootPrefetchAddress | null
): LocationSnapshot {
  const rev = address ?? null;
  const loc: LocationContext = {
    name: rev?.name || `${pre.latitude.toFixed(4)}, ${pre.longitude.toFixed(4)}`,
    city: rev?.city || "",
    region: rev?.region || "",
    country: rev?.country || "",
    locality: rev?.locality || "",
    district: rev?.district || "",
    postalCode: rev?.postalCode || "",
    street: rev?.street || "",
    latitude: pre.latitude,
    longitude: pre.longitude,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    source: pre.approximate ? "ip" : "device",
    accuracy: typeof pre.accuracy === "number" && Number.isFinite(pre.accuracy) ? Math.round(pre.accuracy) : undefined,
    updatedAt: Date.now(),
    approximate: pre.approximate === true,
    provider: pre.provider || (pre.approximate ? "ip-approx" : "windows-native"),
  };
  return commit({
    status: "active",
    permission: pre.approximate ? "unknown" : "granted",
    location: loc,
    error: null,
    errorKind: null,
    updatedAt: Date.now(),
    provider: loc.provider ?? null,
    positionSource: pre.positionSource ?? null,
  });
}

/* ---- Periodic refresh while the app is visible ---- */

let updateTimer: number | null = null;
let visibilityHandler: (() => void) | null = null;

export function startLocationUpdates(intervalMs = 5 * 60 * 1000): () => void {
  stopLocationUpdates();
  const tick = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    void refreshLocation({ allowApprox: true });
  };
  if (typeof window !== "undefined" && typeof window.setInterval === "function") {
    updateTimer = window.setInterval(tick, intervalMs);
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    visibilityHandler = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", visibilityHandler);
  }
  return stopLocationUpdates;
}

export function stopLocationUpdates(): void {
  if (updateTimer !== null && typeof window !== "undefined" && typeof window.clearInterval === "function") {
    window.clearInterval(updateTimer);
  }
  updateTimer = null;
  if (
    visibilityHandler &&
    typeof document !== "undefined" &&
    typeof document.removeEventListener === "function"
  ) {
    document.removeEventListener("visibilitychange", visibilityHandler);
  }
  visibilityHandler = null;
}

/* Test hook: reset in-memory/persisted snapshot state between scenarios. */
export function resetLocationServiceForTests(): void {
  snapshot = { ...EMPTY_SNAPSHOT };
  inflight = null;
  reverseCache.clear();
  try {
    localStorage.removeItem(LOCATION_STATE_KEY);
  } catch {
    /* ignore */
  }
}

/* ---- Location Resolution (Priority-based for existing callers) ---- */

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
    const rev = await reverseGeocodeCached(pos.latitude, pos.longitude).catch(() => null);
    return contextFromFix(pos, rev);
  } catch {
    return null;
  }
}

/* ---- Public API (preserved for callers) ---- */

export async function getCurrentLocation(): Promise<LocationContext | null> {
  // 1. Explicit saved location
  const saved = resolveSavedLocation();
  if (saved) return saved;

  // 2. Contextual (from working memory)
  const contextual = resolveContextualLocation();
  if (contextual) return contextual;

  // 3. Device location (native/browser)
  const device = await resolveDeviceLocation();
  if (device) return device;

  return null;
}

/* Fresh device-only location for the boot greeting: no saved/contextual or
   approximate substitution. Returns null when no real fix is available. */
export async function getLiveLocation(): Promise<LocationContext | null> {
  const snap = await refreshLocation({ allowApprox: false, force: true });
  return snap.location && !snap.location.approximate ? snap.location : null;
}

export async function setLocation(loc: Omit<LocationContext, "updatedAt">): Promise<LocationContext> {
  const full: LocationContext = { ...loc, updatedAt: Date.now() };
  saveLocation(full);
  return full;
}

export async function searchLocation(query: string): Promise<GeocodeResult[]> {
  const fixed = correctSpelling(query);
  if (fixed !== query) query = fixed;
  let res = await nominatimSearch(query);
  if (res.length) return res;
  /* transcription often mangles the spelling ("eiffel towr" -> "Eiffel Tower").
     Fall back to a web search to recover the canonical name, then re-geocode. */
  try {
    const { webSearch } = await import("./research");
    const found = await webSearch(`${query} location map`);
    const qWords = query
      .toLowerCase()
      .split(/[^a-z0-9\u0b80-\u0bff]+/)
      .filter((w) => w.length >= 3 && !/^(?:the|and|for|from|with|temple|location|map)$/.test(w));
    const related = (title: string): boolean => {
      const words = title.toLowerCase().split(/[^a-z0-9\u0b80-\u0bff]+/).filter((w) => w.length >= 3);
      if (!qWords.length) return true;
      return words.some((cw) => qWords.some((qw) => cw === qw || cw.startsWith(qw) || qw.startsWith(cw) || (qw.length >= 5 && cw.length >= 5 && editDistance(qw, cw) <= 2)));
    };
    for (const f of found.slice(0, 3)) {
      const candidate = f.name.replace(/\s*[--|].*$/, "").trim();
      if (candidate.toLowerCase() === query.toLowerCase()) continue;
      if (!related(candidate)) continue;
      const retry = await nominatimSearch(candidate);
      if (retry.length) return retry;
    }
  } catch {
    /* web fallback failed - return the empty result */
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

/* Most detailed honest address we have: locality, district, city, region, postcode, country. */
export function formatLocationFull(loc: LocationContext): string {
  const raw = [loc.locality, loc.district, loc.city, loc.region, loc.postalCode, loc.country]
    .map((p) => String(p ?? "").trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const parts = raw.filter((p) => {
    const k = p.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return parts.join(", ") || loc.name;
}
