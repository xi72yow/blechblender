// image sources for the annotation harness. each provider yields random
// commercially-usable car photos in the target domain (dealership / enthusiast
// presentation shots). openverse + wikimedia need no key; pexels + unsplash use
// a free api key from env when present. add a provider by pushing one with a
// fetchPage(query, page) that returns [{url, meta}].
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// EU-plate focus, make-agnostic: the target is the EU plate (blue band + stars),
// ANY era of car. gotchas learned: generic terms pull junk; motor shows pull
// plate-less NEW cars; ENGLISH terms pull US/UK (no EU band). the two sources
// cover different eras: wikimedia = classic/oldtimer, openverse/flickr = the
// modern tuning scene. queries are car meets across EU languages, one per country
// where free photos actually exist (many small-language meets have 0 hits on the
// free platforms, so they can't go in). cast wide, since junk queries get pruned
// automatically (see isJunk). NOT makes, NOT "Kennzeichen"/"plate".
const QUERIES = [
  // classic / youngtimer meets (wikimedia-strong), one per EU language w/ content
  "Oldtimertreffen",                    // de
  "Youngtimertreffen",                  // de / at
  "oldtimerdag",                        // nl
  "sraz veteránů",                      // cz
  "raduno auto storiche",               // it
  "rassemblement voitures anciennes",   // fr
  "concentración de clásicos",          // es
  "encontro de clássicos",              // pt
  "veteranbiltræf",                     // dk
  "veteranbilsträff",                   // se
  // modern / tuning meets & sports cars (openverse/flickr-strong)
  "GTI Treffen",                        // de / at, modern vw tuning
  "Tuning Treffen",                     // de
  "Carfreitag",                         // de, tuning season opener
  "Nürburgring Nordschleife",           // de, modern sports cars
  // used-car listing
  "auto te koop",                       // nl
];
const UA = "blechblender-bb-trainer (local dataset labelling)";
const pick = a => a[Math.floor(Math.random() * a.length)];
const stemOf = (src, url) =>
  `${src}-${createHash("sha1").update(url).digest("hex").slice(0, 10)}`;

async function getJSON(url, headers){
  const r = await fetch(url, { headers: { "User-Agent": UA, ...headers } });
  if(!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.json();
}

// modest page size (query still rotates often, no make-clumping) but we reach
// deep across many pages so the accessible pool is large, not just the first
// page of each query (was: "no more images available" after ~120)
const PAGE = 10;
const MAX_PAGE = 30;   // random page in 1..MAX_PAGE -> reach ~PAGE*MAX_PAGE deep per query

// --- providers ---------------------------------------------------------
const openverse = {
  name: "openverse", enabled: true,
  async fetchPage(q, page){
    // no license filter: the model isn't reducible to its training images and
    // the raw photos never leave this machine, so any licence is fine for
    // training (EU TDM). the sidecar still records provenance either way.
    const u = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}`
      + `&page=${page}&page_size=${PAGE}&extension=jpg`;
    const j = await getJSON(u);
    return (j.results || []).map(r => ({ url: r.url, meta: {
      source: "openverse", author: r.creator,
      license: `${r.license || ""} ${r.license_version || ""}`.trim(),
      page: r.foreign_landing_url } }));
  },
};

const wikimedia = {
  name: "wikimedia", enabled: true,
  async fetchPage(q, page){
    const u = "https://commons.wikimedia.org/w/api.php?action=query&format=json"
      + `&generator=search&gsrnamespace=6&gsrlimit=${PAGE}`
      + `&gsroffset=${(page - 1) * PAGE}&gsrsearch=${encodeURIComponent("filetype:bitmap " + q)}`
      + "&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=1600";
    const j = await getJSON(u);
    const pages = j.query?.pages ? Object.values(j.query.pages) : [];
    return pages.map(p => p.imageinfo?.[0]).filter(Boolean)
      .filter(i => /\.(jpe?g|png)$/i.test(i.url))
      .map(i => ({ url: i.thumburl || i.url, meta: {
        source: "wikimedia",
        author: i.extmetadata?.Artist?.value?.replace(/<[^>]+>/g, "").trim(),
        license: i.extmetadata?.LicenseShortName?.value, page: i.descriptionurl } }));
  },
};

const pexels = {
  name: "pexels", enabled: !!process.env.PEXELS_KEY,
  async fetchPage(q, page){
    const u = `https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&per_page=${PAGE}&page=${page}`;
    const j = await getJSON(u, { Authorization: process.env.PEXELS_KEY });
    return (j.photos || []).map(p => ({ url: p.src.large2x || p.src.large, meta: {
      source: "pexels", author: p.photographer, license: "Pexels License", page: p.url } }));
  },
};

const unsplash = {
  name: "unsplash", enabled: !!process.env.UNSPLASH_KEY,
  async fetchPage(q, page){
    const u = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(q)}&per_page=${PAGE}&page=${page}`;
    const j = await getJSON(u, { Authorization: `Client-ID ${process.env.UNSPLASH_KEY}` });
    return (j.results || []).map(p => ({ url: p.urls.regular, meta: {
      source: "unsplash", author: p.user?.name, license: "Unsplash License", page: p.links?.html } }));
  },
};

const PROVIDERS = [openverse, wikimedia, pexels, unsplash].filter(p => p.enabled);
export function sourceNames(){ return PROVIDERS.map(p => p.name); }

// round-robin over providers, each with a small buffer of paged results; skip
// stems the caller already has. returns {url, meta, stem} or null when nothing
// fresh turns up after a bounded number of tries.
const buffers = new Map();   // provider name -> queued items
const lastQ = new Map();     // provider name -> last query (avoid back-to-back repeats)
const shuffle = a => { for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; };

// per-query rating from your explicit slider (0 = bad .. 1 = good), optional per
// image. weight is the optimistic mean of the ratings a query got, prior mean 0.5
// so unrated queries sit in the middle and a couple of ratings move them up/down.
const RATINGS = join(dirname(fileURLToPath(import.meta.url)), "ratings.json");
let stats = {};
try { stats = JSON.parse(readFileSync(RATINGS, "utf8")); } catch {}
const weightOf = q => { const s = stats[q]; const sum = s?.sum || 0, n = s?.n || 0; return (sum + 1) / (n + 2); };

// saved-per-query counts, seeded by annotate.mjs from the dataset sidecars
let saveCounts = {};
export function setSaveCounts(counts){ saveCounts = counts || {}; }
// junk = well-rated-down and rarely productive: >10 ratings, weight < 0.2, and
// fewer than 2 images ever labelled from it. such queries stop being drawn.
const isJunk = q => { const s = stats[q]; return !!s && s.n > 10 && weightOf(q) < 0.2 && (saveCounts[q] || 0) < 2; };

function pickQuery(name){
  // weighted random over live queries (junk dropped), avoiding an immediate repeat
  let cands = QUERIES.filter(q => !isJunk(q));
  if(!cands.length) cands = QUERIES.slice();   // all junk? fall back to everything
  if(cands.length > 1) cands = cands.filter(q => q !== lastQ.get(name));
  const ws = cands.map(weightOf), sum = ws.reduce((a, b) => a + b, 0);
  let r = Math.random() * sum, q = cands[cands.length - 1];
  for(let i = 0; i < cands.length; i++){ if((r -= ws[i]) <= 0){ q = cands[i]; break; } }
  lastQ.set(name, q); return q;
}
// annotate.mjs calls this only when you actually move the slider (score in 0..1)
export function recordRating(query, score){
  if(!query || typeof score !== "number") return;
  const s = stats[query] || (stats[query] = { sum:0, n:0 });
  s.sum += score; s.n++;
  try { writeFileSync(RATINGS, JSON.stringify(stats)); } catch {}
}
export function ratings(){
  return QUERIES.map(q => { const s = stats[q] || { sum:0, n:0 };
    return { q, n: s.n, saves: saveCounts[q] || 0, w: weightOf(q), junk: isJunk(q) }; })
    .sort((a, b) => b.w - a.w);
}

export async function nextImage(has){
  if(!PROVIDERS.length) return null;
  for(let tries = 0; tries < 80; tries++){
    const prov = pick(PROVIDERS);
    let buf = buffers.get(prov.name) || [];
    if(!buf.length){
      const q = pickQuery(prov.name);   // tag items with their query for rating
      try { buf = shuffle((await prov.fetchPage(q, 1 + Math.floor(Math.random() * MAX_PAGE))).map(it => ({ ...it, query: q }))); }
      catch { continue; }
    }
    const item = buf.pop();
    buffers.set(prov.name, buf);
    if(!item?.url) continue;
    const stem = stemOf(item.meta.source, item.url);
    if(has(stem)) continue;
    return { ...item, stem };
  }
  return null;
}

// download to dest; verify it is really an image before writing
export async function download(url, dest){
  const r = await fetch(url, { headers: { "User-Agent": UA } });
  if(!r.ok) throw new Error(`download ${r.status}`);
  const ct = r.headers.get("content-type") || "";
  if(!ct.startsWith("image/")) throw new Error(`not an image: ${ct}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if(buf.length < 3000) throw new Error("too small");
  await writeFile(dest, buf);
  return buf.length;
}
