/* Boot prefetch for the welcome popup: starts as soon as the window opens
 * (while loading.html is still on screen) so the location fix, address and
 * weather are ready by the time the app mounts. One native location spawn is
 * shared with the renderer's rooki:location:get IPC. Coordinates are never
 * logged here. */

const https = require("https");
const { getNativeLocation } = require("./location-native.cjs");

const UA = "ROOKI/1.0 (desktop)";
const NATIVE_CACHE_MS = 30000;
const MAX_ACCURACY_M = 5000;
const MAX_FIX_AGE_MS = 120000;

let nativeAt = 0;
let nativeRes = null;
let nativePromise = null;

function getNativeLocationCached() {
  if (nativeRes && nativeRes.ok && Date.now() - nativeAt < NATIVE_CACHE_MS) {
    return Promise.resolve(nativeRes);
  }
  if (!nativePromise) {
    nativePromise = getNativeLocation()
      .then((r) => {
        nativeRes = r;
        nativeAt = Date.now();
        return r;
      })
      .finally(() => {
        nativePromise = null;
      });
  }
  return nativePromise;
}

function fetchJson(url, headers = {}, timeoutMs = 8000, redirects = 2) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": UA, ...headers } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        fetchJson(new URL(res.headers.location, url).toString(), headers, timeoutMs, redirects - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`http ${res.statusCode}`));
        return;
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => {
        body += d;
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

async function reverseGeocode(lat, lon) {
  const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}&addressdetails=1&zoom=18`;
  const d = await fetchJson(url, { Accept: "application/json", "Accept-Language": "en" }, 7000);
  if (!d || !d.display_name) return null;
  const a = d.address || {};
  return {
    name: String(d.display_name),
    city: a.city || a.town || a.village || a.municipality || a.state_district || a.county || "",
    region: a.state || a.region || "",
    country: a.country || "",
    locality: a.neighbourhood || a.suburb || a.quarter || a.hamlet || "",
    district: a.state_district || a.county || a.city_district || "",
    postalCode: a.postcode || "",
    street: a.road || a.pedestrian || a.footway || a.cycleway || a.path || "",
  };
}

async function fetchWeather(lat, lon) {
  const raw = await fetchJson(`https://wttr.in/${lat},${lon}?format=j1`, { Accept: "application/json" }, 8000);
  const cur = raw && raw.current_condition && raw.current_condition[0];
  if (!cur) return null;
  const day = (raw.weather && raw.weather[0]) || {};
  const temp = parseFloat(cur.temp_C);
  if (!Number.isFinite(temp)) return null;
  let rain = 0;
  for (const h of day.hourly || []) {
    const v = parseInt(h.chanceofrain || "0", 10);
    if (Number.isFinite(v) && v > rain) rain = v;
  }
  const high = parseFloat(day.maxtempC);
  const low = parseFloat(day.mintempC);
  return {
    temp: Math.round(temp),
    condition: String((cur.weatherDesc && cur.weatherDesc[0] && cur.weatherDesc[0].value) || "Unknown").trim(),
    high: Number.isFinite(high) ? Math.round(high) : Math.round(temp),
    low: Number.isFinite(low) ? Math.round(low) : Math.round(temp),
    rain,
  };
}

async function ipLocation() {
  const d = await fetchJson("https://ipwho.is/", { Accept: "application/json" }, 5000);
  if (!d || !d.success) return null;
  const latitude = Number(d.latitude);
  const longitude = Number(d.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return {
    latitude,
    longitude,
    city: d.city || "",
    region: d.region || "",
    country: d.country || "",
  };
}

function validFix(r) {
  if (!r || !r.ok) return null;
  const latitude = Number(r.latitude);
  const longitude = Number(r.longitude);
  const accuracy = Number(r.accuracy);
  const timestamp = Number(r.timestamp) || Date.now();
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) < 1e-6 && Math.abs(longitude) < 1e-6) return null;
  if (!Number.isFinite(accuracy) || accuracy <= 0 || accuracy > MAX_ACCURACY_M) return null;
  if (Math.abs(Date.now() - timestamp) > MAX_FIX_AGE_MS) return null;
  return { latitude, longitude, accuracy, timestamp };
}

async function runPrefetch() {
  let base = null;
  let fix = null;
  try {
    fix = await getNativeLocationCached();
  } catch {
    fix = null;
  }
  const good = validFix(fix);
  if (good) {
    base = {
      ...good,
      provider: "windows-native",
      approximate: false,
      permission: "granted",
      positionSource: fix.positionSource || null,
    };
  } else {
    /* device fix unavailable/inaccurate: clearly-labelled network fallback */
    try {
      const ip = await ipLocation();
      if (ip) {
        base = {
          latitude: ip.latitude,
          longitude: ip.longitude,
          accuracy: null,
          timestamp: Date.now(),
          provider: "ip-approx",
          approximate: true,
          permission: (fix && fix.permission) || "unknown",
          positionSource: "IP",
          ipCity: ip.city,
          ipRegion: ip.region,
          ipCountry: ip.country,
        };
      }
    } catch {
      base = null;
    }
  }
  if (!base) {
    return { ok: false, error: (fix && fix.error) || "location_unavailable", location: null, address: null, weather: null };
  }
  const [rev, weather] = await Promise.all([
    reverseGeocode(base.latitude, base.longitude).catch(() => null),
    fetchWeather(base.latitude, base.longitude).catch(() => null),
  ]);
  const address =
    rev ||
    (base.approximate
      ? {
          name: [base.ipCity, base.ipRegion, base.ipCountry].filter(Boolean).join(", "),
          city: base.ipCity || "",
          region: base.ipRegion || "",
          country: base.ipCountry || "",
          locality: "",
          district: "",
          postalCode: "",
          street: "",
        }
      : null);
  delete base.ipCity;
  delete base.ipRegion;
  delete base.ipCountry;
  return { ok: true, error: null, location: base, address, weather };
}

let prefetchPromise = null;
function getPrefetch() {
  if (!prefetchPromise) prefetchPromise = runPrefetch();
  return prefetchPromise;
}

module.exports = { getNativeLocationCached, getPrefetch };
