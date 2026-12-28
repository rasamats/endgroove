const USER_AGENT = "EndgrooveApp/1.0 (+https://endgroove.netlify.app)";

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function formatOsmAddress(tags = {}) {
  const parts = [];
  const street = [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ").trim();
  if (street) parts.push(street);
  if (tags["addr:city"]) parts.push(tags["addr:city"]);
  if (tags["addr:state"]) parts.push(tags["addr:state"]);
  return parts.join(", ");
}

export async function handleNearbyStoresRequest(req, { fetchImpl = null } = {}) {
  const activeFetch = fetchImpl || fetch;
  let lat = NaN;
  let lng = NaN;
  let radiusMeters = 350;

  if (req.method === "GET") {
    const url = new URL(req.url);
    lat = Number(url.searchParams.get("lat"));
    lng = Number(url.searchParams.get("lng"));
    if (url.searchParams.get("radius")) {
      radiusMeters = Number(url.searchParams.get("radius"));
    }
  } else if (req.method === "POST") {
    const body = await req.json().catch(() => ({}));
    lat = Number(body && body.lat);
    lng = Number(body && body.lng);
    if (body && body.radiusMeters) {
      radiusMeters = Number(body.radiusMeters);
    }
  } else {
    return new Response("Method Not Allowed", { status: 405 });
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return Response.json({ error: "Valid lat and lng coordinates are required" }, { status: 400 });
  }

  const clampedRadius = Math.min(Math.max(Number.isFinite(radiusMeters) ? Math.round(radiusMeters) : 350, 80), 2500);
  const overpassQuery = `[out:json][timeout:6];(node["shop"~"^(music|records)$"](around:${clampedRadius},${lat},${lng});way["shop"~"^(music|records)$"](around:${clampedRadius},${lat},${lng});node["music"="vinyl"](around:${clampedRadius},${lat},${lng});way["music"="vinyl"](around:${clampedRadius},${lat},${lng}););out center 25;`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);
  try {
    const res = await activeFetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        "User-Agent": USER_AGENT
      },
      body: `data=${encodeURIComponent(overpassQuery)}`,
      signal: controller.signal
    });
    if (!res || !res.ok) {
      return Response.json({ ok: true, stores: [], currentStore: null, source: "overpass-unavailable" });
    }
    const data = await res.json().catch(() => ({}));
    const elements = Array.isArray(data && data.elements) ? data.elements : [];
    const seen = new Set();
    const stores = [];

    for (const el of elements) {
      const tags = (el && el.tags) || {};
      const name = String(tags.name || "").trim();
      if (!name) continue;
      const elLat = Number(el.lat != null ? el.lat : el.center && el.center.lat);
      const elLng = Number(el.lon != null ? el.lon : el.center && el.center.lon);
      if (!Number.isFinite(elLat) || !Number.isFinite(elLng)) continue;
      const dedupeKey = `${name.toLowerCase()}::${Math.round(elLat * 1000)},${Math.round(elLng * 1000)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const distanceMeters = haversineMeters(lat, lng, elLat, elLng);
      stores.push({
        id: `osm-${el.type || "node"}-${el.id}`,
        name,
        address: formatOsmAddress(tags),
        lat: elLat,
        lng: elLng,
        distanceMeters,
        inStore: distanceMeters <= 120
      });
    }

    stores.sort((a, b) => a.distanceMeters - b.distanceMeters);
    const currentStore = stores.find((s) => s.inStore) || null;
    return Response.json({
      ok: true,
      stores: stores.slice(0, 8),
      currentStore,
      source: "osm-overpass"
    });
  } catch {
    return Response.json({ ok: true, stores: [], currentStore: null, source: "overpass-timeout" });
  } finally {
    clearTimeout(timer);
  }
}

export default async (req) => handleNearbyStoresRequest(req);
