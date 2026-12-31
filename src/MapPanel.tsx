import { useEffect, useRef, useState, useCallback } from "react";
import * as L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  getCurrentLocation,
  setLocation,
  reverseGeocode,
  searchLocation,
} from "./location";
import { upsertMemory } from "./memory";
import { createTask, enrichTravelTask } from "./scheduler";
import { webImageSearch, researchTopic } from "./research";
import type { ImageRef, ResearchMode } from "./research";

interface PlaceHit {
  name: string;
  city: string;
  region: string;
  country: string;
  latitude: number;
  longitude: number;
}

interface RouteDetail {
  origin: { latitude: number; longitude: number };
  destination: { latitude: number; longitude: number; name: string };
  geometry: [number, number][];
  bounds: { minLat: number; minLon: number; maxLat: number; maxLon: number };
  distanceMeters: number;
  durationSeconds: number;
  steps: string[];
  mode: string;
}

export interface MapSeed {
  id: number;
  kind: "locate" | "route" | "place";
  query?: string;
  name?: string;
  latitude?: number;
  longitude?: number;
  results?: PlaceHit[];
  origin?: { latitude: number; longitude: number } | null;
  destination?: { latitude: number; longitude: number; name: string };
  geometry?: [number, number][];
  bounds?: { minLat: number; minLon: number; maxLat: number; maxLon: number };
  distanceMeters?: number;
  durationSeconds?: number;
  steps?: string[];
  mode?: string;
}

export const kmLabel = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.round(m)} m`);

export const etaLabel = (s: number) => {
  const min = Math.max(1, Math.round(s / 60));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
};

interface MapPanelProps {
  onClose: () => void;
  seed?: MapSeed | null;
}

const markerIcon = (cls: string, size: number) =>
  L.divIcon({
    className: `rooki-marker-dot ${cls}`,
    html: `<div class="rooki-marker ${cls}"></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });

export default function MapPanel({ onClose, seed }: MapPanelProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersRef = useRef<L.Marker[]>([]);
  const originMarkerRef = useRef<L.Marker | null>(null);
  const routeLineRef = useRef<L.Polyline | null>(null);
  const readyRef = useRef(false);

  const [tab, setTab] = useState<"map" | "images" | "info">("map");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"idle" | "searching" | "error" | "success">("idle");
  const [places, setPlaces] = useState<PlaceHit[]>([]);
  const [selected, setSelected] = useState<PlaceHit | null>(null);
  const [origin, setOrigin] = useState<{ latitude: number; longitude: number } | null>(null);
  const [images, setImages] = useState<ImageRef[]>([]);
  const [imagesLoading, setImagesLoading] = useState(false);
  const [info, setInfo] = useState<{ answer: string; sources: { name: string; url?: string }[] } | null>(null);
  const [infoLoading, setInfoLoading] = useState(false);
  const [routeInfo, setRouteInfo] = useState<{ km: string; eta: string; steps: string[]; mode: string } | null>(null);
  const [showSteps, setShowSteps] = useState(false);

  const clearMarkers = useCallback(() => {
    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];
    originMarkerRef.current?.remove();
    originMarkerRef.current = null;
    routeLineRef.current?.remove();
    routeLineRef.current = null;
  }, []);

  const drawRoute = useCallback((from: { latitude: number; longitude: number }, to: PlaceHit) => {
    const map = mapRef.current;
    if (!map) return;
    const points: L.LatLngExpression[] = [
      [from.latitude, from.longitude],
      [to.latitude, to.longitude],
    ];
    if (routeLineRef.current) routeLineRef.current.setLatLngs(points);
    else
      routeLineRef.current = L.polyline(points, {
        color: "#a78bfa",
        weight: 3,
        dashArray: "6 6",
        opacity: 0.9,
      }).addTo(map);
  }, []);

  const showPlaces = useCallback(
    (hits: PlaceHit[], org: { latitude: number; longitude: number } | null, focusQuery: string) => {
      const map = mapRef.current;
      if (!map || !hits.length) return;
      clearMarkers();
      setRouteInfo(null);
      setShowSteps(false);
      setPlaces(hits);
      const primary = hits[0];
      setSelected(primary);
      setStatus("success");

      hits.forEach((p, i) => {
        const primaryHit = i === 0;
        const mk = L.marker([p.latitude, p.longitude], {
          icon: markerIcon(primaryHit ? "primary" : "", primaryHit ? 18 : 14),
        }).addTo(map);
        const short = p.city && p.name.startsWith(p.city) ? p.region || p.country : [p.city, p.country].filter(Boolean).join(", ");
        mk.bindPopup(
          `<div class="rp-title">${p.name.split(",")[0]}</div>
           <div class="rp-sub">${short}</div>
           <div class="rp-coords">${p.latitude.toFixed(4)}, ${p.longitude.toFixed(4)}</div>`,
          { offset: L.point(0, -10), maxWidth: 260, className: "rooki-popup" }
        );
        markersRef.current.push(mk);
      });
      markersRef.current[0]?.openPopup();

      if (org) {
        setOrigin(org);
        originMarkerRef.current = L.marker([org.latitude, org.longitude], {
          icon: markerIcon("origin", 14),
          interactive: false,
        }).addTo(map);
        drawRoute(org, primary);
      }

      if (hits.length === 1) {
        map.flyTo([primary.latitude, primary.longitude], 13, { duration: 1.2 });
      } else {
        const b = L.latLngBounds(hits.map((p) => [p.latitude, p.longitude] as [number, number]));
        if (org) b.extend([org.latitude, org.longitude]);
        map.fitBounds(b, { padding: [70, 70], duration: 1.2 });
      }

      setImages([]);
      setImagesLoading(true);
      webImageSearch(focusQuery || primary.name)
        .then(setImages)
        .catch(() => setImages([]))
        .finally(() => setImagesLoading(false));
      setInfo(null);
    },
    [clearMarkers, drawRoute]
  );

  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || mapRef.current) return;
    const map = L.map(container, {
      center: [13.0827, 80.2707],
      zoom: 10,
      zoomControl: false,
    });
    L.control.zoom({ position: "topright" }).addTo(map);
    /* Esri Dark Gray canvas — free, no API key, dark by default (Carto now
       serves "API KEY REQUIRED" tiles without a key) */
    L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      { maxZoom: 19, maxNativeZoom: 16, attribution: "Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ" }
    ).addTo(map);
    L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      { maxZoom: 19, maxNativeZoom: 16 }
    ).addTo(map);
    map.on("click", async (e) => {
      setStatus("searching");
      const { lat, lng } = e.latlng;
      const rev = await reverseGeocode(lat, lng);
      if (!rev) {
        setStatus("error");
        return;
      }
      showPlaces(
        [{ name: rev.name, city: rev.city, region: rev.region, country: rev.country, latitude: lat, longitude: lng }],
        origin,
        rev.city || rev.name
      );
    });
    mapRef.current = map;
    readyRef.current = true;
    setTimeout(() => map.invalidateSize(), 0);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => map.invalidateSize()) : null;
    ro?.observe(container);
    getCurrentLocation()
      .then((loc) => {
        if (loc && loc.latitude && loc.longitude && mapRef.current) {
          mapRef.current.flyTo([loc.latitude, loc.longitude], 12, { duration: 1.2 });
        }
      })
      .catch(() => {});
    return () => {
      ro?.disconnect();
      map.remove();
      mapRef.current = null;
      readyRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onLocate = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        query: string;
        results: PlaceHit[];
        origin: { latitude: number; longitude: number } | null;
      };
      setQuery(detail.query);
      const tryShow = () => {
        if (readyRef.current) showPlaces(detail.results, detail.origin, detail.query);
        else setTimeout(tryShow, 250);
      };
      tryShow();
    };
    window.addEventListener("rooki-map-locate", onLocate);
    return () => window.removeEventListener("rooki-map-locate", onLocate);
  }, [showPlaces]);

  /* draw a road route (real geometry from location.manage) on the shared
     rooki-route layer; retries until the map's layers are up */
  const pendingRouteRef = useRef<RouteDetail | null>(null);
  const drawRouteFull = useCallback(
    (d: RouteDetail): boolean => {
      const map = mapRef.current;
      if (!map || !readyRef.current) return false;
      clearMarkers();
      setStatus("success");
      setQuery(`${d.destination.name} · route by ${d.mode}`);
      const points: L.LatLngExpression[] = d.geometry.map(([lat, lon]) => [lat, lon]);
      routeLineRef.current = L.polyline(points, {
        color: "#a78bfa",
        weight: 4,
        opacity: 0.9,
      }).addTo(map);
      originMarkerRef.current = L.marker([d.origin.latitude, d.origin.longitude], {
        icon: markerIcon("origin", 14),
        interactive: false,
      }).addTo(map);
      markersRef.current.push(
        L.marker([d.destination.latitude, d.destination.longitude], {
          icon: markerIcon("primary", 18),
        }).addTo(map)
      );
      if (d.bounds && Number.isFinite(d.bounds.minLon)) {
        map.fitBounds(
          [
            [d.bounds.minLat, d.bounds.minLon],
            [d.bounds.maxLat, d.bounds.maxLon],
          ],
          { padding: [70, 70], duration: 1.2 }
        );
      }
      setRouteInfo({
        km: kmLabel(d.distanceMeters ?? 0),
        eta: etaLabel(d.durationSeconds ?? 0),
        steps: d.steps ?? [],
        mode: d.mode ?? "driving",
      });
      setShowSteps(false);
      setSelected({
        name: d.destination.name || "Destination",
        city: "",
        region: "",
        country: "",
        latitude: d.destination.latitude,
        longitude: d.destination.longitude,
      });
      setPlaces([{
        name: d.destination.name || "Destination",
        city: "",
        region: "",
        country: "",
        latitude: d.destination.latitude,
        longitude: d.destination.longitude,
      }]);
      return true;
    },
    [clearMarkers]
  );

  useEffect(() => {
    const onRoute = (e: Event) => {
      pendingRouteRef.current = (e as CustomEvent).detail as RouteDetail;
      const tryDraw = () => {
        const d = pendingRouteRef.current;
        if (d && drawRouteFull(d)) pendingRouteRef.current = null;
        else setTimeout(tryDraw, 250);
      };
      tryDraw();
    };
    window.addEventListener("rooki-map-route", onRoute);
    return () => window.removeEventListener("rooki-map-route", onRoute);
  }, [drawRouteFull]);

  /* seeds buffered by App when the panel was closed (events fired before mount) */
  useEffect(() => {
    if (!seed) return;
    let cancelled = false;
    const whenReady = (fn: () => void, attempt = 0) => {
      if (cancelled) return;
      if (readyRef.current) fn();
      else if (attempt < 40) setTimeout(() => whenReady(fn, attempt + 1), 200);
    };
    if (seed.kind === "route" && seed.origin && seed.destination) {
      const detail: RouteDetail = {
        origin: seed.origin,
        destination: seed.destination,
        geometry: seed.geometry ?? [],
        bounds: seed.bounds ?? { minLat: 0, minLon: 0, maxLat: 0, maxLon: 0 },
        distanceMeters: seed.distanceMeters ?? 0,
        durationSeconds: seed.durationSeconds ?? 0,
        steps: seed.steps ?? [],
        mode: seed.mode ?? "driving",
      };
      pendingRouteRef.current = detail;
      whenReady(() => {
        if (drawRouteFull(detail)) pendingRouteRef.current = null;
      });
    } else if (seed.kind === "locate") {
      whenReady(() => showPlaces(seed.results ?? [], seed.origin ?? null, seed.query ?? ""));
    } else if (seed.kind === "place") {
      if (seed.latitude != null && seed.longitude != null) {
        const hit: PlaceHit = {
          name: seed.name || seed.query || "Reminder location",
          city: "",
          region: "",
          country: "",
          latitude: seed.latitude,
          longitude: seed.longitude,
        };
        whenReady(() => {
          setRouteInfo(null);
          showPlaces([hit], origin, seed.query || hit.name);
          setSelected(hit);
        });
      } else if (seed.query) {
        whenReady(() => {
          searchLocation(seed.query!)
            .then((res) => {
              if (cancelled) return;
              if (!res.length) { setStatus("error"); return; }
              showPlaces(
                res.slice(0, 5).map((r) => ({
                  name: r.name, city: r.city, region: r.region, country: r.country,
                  latitude: r.latitude, longitude: r.longitude,
                })),
                origin,
                seed.query!
              );
            })
            .catch(() => setStatus("error"));
        });
      }
    }
    return () => { cancelled = true; };
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [seed?.id]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tab === "map") map.invalidateSize();
  }, [tab]);

  const handleSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setStatus("searching");
    const res = await searchLocation(q).catch(() => []);
    if (!res.length) {
      setStatus("error");
      return;
    }
    let org = origin;
    if (!org) {
      try {
        const pos = await (await import("./location")).getDeviceLocation();
        org = { latitude: pos.latitude, longitude: pos.longitude };
      } catch {}
    }
    showPlaces(
      res.slice(0, 5).map((r) => ({
        name: r.name, city: r.city, region: r.region, country: r.country,
        latitude: r.latitude, longitude: r.longitude,
      })),
      org,
      q
    );
  };

  const handleSelect = (p: PlaceHit) => {
    setSelected(p);
    const map = mapRef.current;
    if (map) {
      map.flyTo([p.latitude, p.longitude], 13, { duration: 1.1 });
      const mk = markersRef.current.find((m) => {
        const ll = m.getLatLng();
        return Math.abs(ll.lat - p.latitude) < 1e-6 && Math.abs(ll.lng - p.longitude) < 1e-6;
      });
      mk?.togglePopup();
    }
    if (origin) drawRoute(origin, p);
  };

  const handleInfo = async () => {
    if (!selected || info || infoLoading) return;
    setInfoLoading(true);
    const res = await researchTopic({
      text: `${selected.name.split(",")[0]} recent news history`,
      lang: "en",
      settings: JSON.parse(localStorage.getItem("rooki.settings.v1") || "{}"),
      followUp: false,
      mode: "news" as ResearchMode,
      isCurrent: () => true,
      onLog: () => {},
    }).catch(() => null);
    if (res) {
      setInfo({
        answer: typeof res.answer === "string" ? res.answer : res.answer.en,
        sources: res.sources.map((s) => ({ name: s.name, url: s.url })),
      });
    }
    setInfoLoading(false);
  };

  const handleSave = async () => {
    if (!selected) return;
    await setLocation({
      name: selected.name, city: selected.city, region: selected.region, country: selected.country,
      latitude: selected.latitude, longitude: selected.longitude,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, source: "map",
    });
    upsertMemory("pref", `Preferred location is ${selected.name}.`, {
      memoryType: "permanent", category: "location", key: "default_location",
      source: "explicit", confidence: "0.9",
    });
    setStatus("success");
  };

  const handleCalendar = async () => {
    if (!selected) return;
    const { task } = await createTask({
      title: `Event at ${selected.name.split(",")[0]}`,
      trigger: { kind: "once", dayOffset: 1, hour: 10, minute: 0 },
      description: `Location: ${selected.name} (${selected.latitude.toFixed(4)}, ${selected.longitude.toFixed(4)})`,
      leadMinutes: 30,
      durationMin: 60,
    });
    void enrichTravelTask(task.id).catch(() => {});
    setStatus("success");
  };

  const handleRemember = async () => {
    if (!selected) return;
    upsertMemory("fact", `Favorite place: ${selected.name} (${selected.latitude.toFixed(4)}, ${selected.longitude.toFixed(4)})`, {
      memoryType: "permanent", category: "location",
      key: `favorite_${(selected.city || selected.name).toLowerCase().replace(/\s+/g, "_").slice(0, 40)}`,
      source: "explicit", confidence: "0.95",
    });
    setStatus("success");
  };

  const handleDirections = async () => {
    if (!selected) return;
    const dest = `${selected.latitude},${selected.longitude}`;
    const src = origin ? `${origin.latitude},${origin.longitude}` : "Current+Location";
    if (!origin) {
      window.open(`https://www.google.com/maps/dir/?api=1&origin=${src}&destination=${dest}`, "_blank");
      return;
    }
    setStatus("searching");
    try {
      const { route } = await import("./locationIntel");
      const rt = await route(origin, { latitude: selected.latitude, longitude: selected.longitude }, "driving");
      if (rt) {
        setStatus("success");
        drawRouteFull({
          origin,
          destination: { latitude: selected.latitude, longitude: selected.longitude, name: selected.name },
          geometry: rt.geometry,
          bounds: rt.bounds,
          distanceMeters: rt.distanceMeters,
          durationSeconds: rt.durationSeconds,
          steps: rt.steps,
          mode: "driving",
        });
        return;
      }
    } catch {
      /* fall back to external directions */
    }
    setStatus("idle");
    window.open(`https://www.google.com/maps/dir/?api=1&origin=${src}&destination=${dest}`, "_blank");
  };

  return (
    <div className="map-panel">
      <div className="map-header">
        <span className="map-title">ROOKI Map</span>
        <div className="map-tabs" role="tablist">
          {(["map", "images", "info"] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              className={`map-tab${tab === t ? " active" : ""}`}
              onClick={() => setTab(t)}
            >
              {t === "map" ? "Map" : t === "images" ? "Images" : "Info"}
            </button>
          ))}
        </div>
        <button className="map-close" onClick={onClose} aria-label="close map">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div className={`map-body${tab === "map" ? "" : " offscreen"}`}>
        <div className="map-search">
          <input
            type="text"
            placeholder="Search location..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSearch()}
            disabled={status === "searching"}
          />
          <button onClick={handleSearch} disabled={status === "searching" || !query.trim()}>
            {status === "searching" ? "..." : "Go"}
          </button>
          {status === "error" && <span className="map-error">Location not found</span>}
        </div>

        <div className="map-container" ref={mapContainerRef} />

        {routeInfo && (
          <div className="map-route-chip">
            <div className="map-route-line">
              <span className="map-route-mode">{routeInfo.mode}</span>
              <b>{routeInfo.km}</b>
              <i>·</i>
              <b>{routeInfo.eta}</b>
              {routeInfo.steps.length > 0 && (
                <button className="map-route-toggle" onClick={() => setShowSteps((v) => !v)}>
                  {showSteps ? "Hide steps" : `${routeInfo.steps.length} steps`}
                </button>
              )}
              <button className="map-route-x" onClick={() => setRouteInfo(null)} aria-label="clear route">×</button>
            </div>
            {showSteps && (
              <ol className="map-route-steps">
                {routeInfo.steps.slice(0, 14).map((s, i) => <li key={i}>{s}</li>)}
              </ol>
            )}
          </div>
        )}

        {places.length > 1 && (
          <div className="map-suggest">
            <span className="map-suggest-label">Did you mean</span>
            {places.map((p, i) => (
              <button
                key={i}
                className={`map-suggest-chip${selected === p ? " active" : ""}`}
                onClick={() => handleSelect(p)}
              >
                {p.name.split(",")[0]}
                {p.country ? <em>{p.country}</em> : null}
              </button>
            ))}
          </div>
        )}

        {selected && (
          <div className="map-location-card">
            <div className="location-card-header">
              <div className="location-info">
                <span className="location-name">{selected.name.split(",")[0]}</span>
                <span className="location-coords">
                  {selected.latitude.toFixed(4)}, {selected.longitude.toFixed(4)}
                </span>
              </div>
              <button
                className="location-card-close"
                onClick={() => {
                  setSelected(null);
                  setPlaces([]);
                  clearMarkers();
                }}
                aria-label="clear selection"
              >
                ×
              </button>
            </div>
            <div className="location-actions">
              <button className="action-btn primary" onClick={handleSave} title="Save as default location">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                </svg>
                <span>Save</span>
              </button>
              <button className="action-btn" onClick={handleCalendar} title="Add to calendar">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                  <line x1="16" y1="2" x2="16" y2="6" />
                  <line x1="8" y1="2" x2="8" y2="6" />
                  <line x1="3" y1="10" x2="21" y2="10" />
                </svg>
                <span>Calendar</span>
              </button>
              <button className="action-btn" onClick={handleRemember} title="Remember this place">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 21C7 17 3 13.5 3 9.5A4.5 4.5 0 0 1 12 6a4.5 4.5 0 0 1 9 3.5c0 4-4 7.5-9 11.5z" />
                </svg>
                <span>Remember</span>
              </button>
              <button className="action-btn" onClick={handleDirections} title="Get directions">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polygon points="3 11 22 2 13 21 13 11 3 11" />
                </svg>
                <span>Directions</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {tab === "images" && (
        <div className="map-images">
          {imagesLoading && <div className="map-images-empty">Loading images…</div>}
          {!imagesLoading && !images.length && (
            <div className="map-images-empty">No images yet — locate a place first.</div>
          )}
          {images.map((img, i) => (
            <a key={i} className="map-image" href={img.url} target="_blank" rel="noreferrer" title={img.title}>
              <img src={img.thumb} alt={img.title} loading="lazy" />
              <span>{img.title}</span>
            </a>
          ))}
        </div>
      )}

      {tab === "info" && (
        <div className="map-info">
          {!selected && <div className="map-images-empty">Locate a place to see its story.</div>}
          {selected && !info && !infoLoading && (
            <button className="action-btn primary map-info-load" onClick={handleInfo}>
              Load news &amp; history for {selected.name.split(",")[0]}
            </button>
          )}
          {infoLoading && <div className="map-images-empty">Researching…</div>}
          {info && (
            <>
              <div className="map-info-answer">{info.answer}</div>
              <div className="map-info-sources">
                {info.sources.slice(0, 6).map((s, i) => (
                  <a key={i} className="map-info-source" href={s.url} target="_blank" rel="noreferrer">
                    {s.name}
                  </a>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      <div className="map-footer">
        <span>Click map to select · voice: "locate …" / "where is …"</span>
      </div>
    </div>
  );
}
