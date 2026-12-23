// Read public release evidence without sending a collector's credentials, shelf or photos.
const clean = (value, length = 220) => String(value || "").trim().slice(0, length);
const id = value => /^[1-9]\d{0,10}$/.test(String(value)) ? String(value) : "";
const list = value => Array.isArray(value) ? value.filter(Boolean) : [];
const date = value => clean(value).replace(/(-00){1,2}$/, "").replace(/^0000$/, "");
const join = values => [...new Set(values.filter(Boolean))].join(" · ");
const cat = value => /^none$/i.test(clean(value)) ? "" : clean(value);
function image(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && /(^|\.)discogs\.com$/i.test(url.hostname) && !/spacer\.gif/i.test(url.pathname)) return url.href;
  } catch {}
  return "";
}

export function releaseInfo(d) {
  // Label matrices can differ from inscriptions in the runout. Retain all side and variant annotations.
  const identifiers = list(d.identifiers).filter(row => row.value).slice(0, 600).map(row =>
    ({ type: clean(row.type), desc: clean(row.description), value: clean(row.value, 500) }));
  const companies = list(d.companies).filter(c => c.name && c.entity_type_name).map(c =>
    ({ role: clean(c.entity_type_name), name: clean(c.name), id: id(c.id), number: cat(c.catno) }));
  return {
    release: id(d.id), master: id(d.master_id),
    artist: clean(d.artists_sort || list(d.artists).map(a => a.name).join(", ")), title: clean(d.title),
    date: date(d.released || d.year), country: clean(d.country),
    label: join(list(d.labels).map(l => clean(l.name))), cat: join(list(d.labels).map(l => cat(l.catno))),
    format: join(list(d.formats).map(f => [f.qty > 1 ? String(Number(f.qty)) + "×" : "", clean(f.name),
      ...list(f.descriptions).map(d => clean(d)), clean(f.text)].filter(Boolean).join(" "))),
    notes: clean(d.notes, 8000), status: clean(d.status),
    photos: list(d.images).map(i => ({ large: image(i.uri || i.resource_url), small: image(i.uri150 || i.uri) }))
      .filter(i => i.large).slice(0, 36),
    identifiers, companies, truncated: list(d.identifiers).length > 600 || clean(d.notes, 8001).length > 8000
  };
}

export function versionInfo(data, page) {
  const versions = list(data.versions).filter(v => id(v.id) && (!v.major_formats?.length ||
    list(v.major_formats).some(name => /vinyl/i.test(name)))).map(v => ({
    release: id(v.id), country: clean(v.country), label: clean(v.label), cat: cat(v.catno),
    date: date(v.released), format: clean(v.format)
  }));
  return { versions, page, pages: Number(data.pagination?.pages) || 1 };
}

export default async function editions(req) {
  if (req.method !== "GET") return Response.json({error:"Use GET."}, {status:405});
  const args = new URL(req.url).searchParams;
  const release = id(args.get("release")), master = id(args.get("master"));
  const page = Number(args.get("page") || 1);
  if ((!release && !master) || (release && master) || !Number.isInteger(page) || page < 1 || page > 1000) {
    return Response.json({error:"Choose a Discogs release or master."}, {status:400});
  }
  const path = release ? "releases/" + release :
    "masters/" + master + "/versions?format=Vinyl&per_page=100&page=" + page;
  const headers = {"User-Agent": "EndgrooveApp/1.0 (+https://endgroove.netlify.app)", Accept:"application/json"};
  const key = process.env.DISCOGS_CONSUMER_KEY, secret = process.env.DISCOGS_CONSUMER_SECRET;
  if (key && secret) headers.Authorization = "Discogs key=" + key + ", secret=" + secret;
  try {
    const res = await fetch("https://api.discogs.com/" + path, {headers, redirect:"error", signal:AbortSignal.timeout(7500)});
    if (res.status === 429) return Response.json({error:"Discogs is busy. Try again in a minute."}, {status:429});
    if (!res.ok) throw Error();
    const data = await res.json();
    if (release ? id(data.id) !== release : !Array.isArray(data.versions)) throw Error();
    return Response.json(release ? releaseInfo(data) : versionInfo(data, page), {
      headers:{"Cache-Control":"public, max-age=900"}
    });
  } catch {
    return Response.json({error:"Discogs evidence is temporarily unavailable."}, {status:502});
  }
}
