// Human-in-the-loop annotation harness for the plate-corner pose model.
//
// Pulls random commercially-usable car photos from several online sources (plus
// any local files in inbox/), loads each into the running web app with the
// current corner suggestion, you correct or reject it, and Node writes the image
// + a YOLO-pose label straight to dataset/ (no browser download / IndexedDB).
//
// Label rules (consistency matters more than volume):
//   - only clearly visible plates in the target domain (dealership / enthusiast
//     shots: frontal or slightly angled, plate large and centred)
//   - the PLATE ONLY, never the holder / frame around it
//   - reject anything blurry, angled-away, tiny, or off-domain (just press D)
//
// Keys (focus the browser window):  S = save & next   D = reject/next   Q = quit
//
// Usage:
//   1. serve the app:  node ../serve.mjs                    (PORT sets the port)
//   2. optional keys:  PEXELS_KEY=… UNSPLASH_KEY=…  (extra sources; free keys)
//   3. node annotate.mjs
//
// Env:  APP_URL (default http://localhost:4173/), PEXELS_KEY, UNSPLASH_KEY

import puppeteer from "puppeteer";
import { readdir, mkdir, copyFile, writeFile, unlink, readFile, appendFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, extname, basename } from "node:path";
import { tmpdir } from "node:os";
import { nextImage, download, sourceNames, recordRating, ratings, setSaveCounts } from "./sources.mjs";

const sha1 = buf => createHash("sha1").update(buf).digest("hex");

const SEEN = "seen.txt";   // persisted content hashes of every image ever shown
const INBOX = "inbox";
const OUT_IMG = "dataset/images";
const OUT_LBL = "dataset/labels";
const APP = process.env.APP_URL || "http://localhost:4173/";
const IMG_EXT = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const EXTS = [".jpg", ".jpeg", ".png", ".webp"];
// review mode: re-check already-labelled images instead of pulling new ones.
// "flagged" = corner-order errors (see winding), else all; FILES / SAMPLE narrow it.
const REVIEW = process.env.REVIEW || "";

// post a line to the app's annotate status bar (no-op if the hook isn't there)
const status = (p, m) => p.evaluate(x => window.__bbStatus && window.__bbStatus(x), m).catch(() => {});
// push the current query ranking into the app's live panel
const pushRatings = p => p.evaluate(r => window.__bbRatings && window.__bbRatings(r), ratings()).catch(() => {});

// derive a YOLO-pose line from 4 normalized corners (tl,tr,br,bl); class 0,
// box = the corners' bounding box, each keypoint visible (v=2)
function poseLabel(pts){
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys);
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, w = x2 - x1, h = y2 - y1;
  const kpts = pts.map(p => `${p.x.toFixed(6)} ${p.y.toFixed(6)} 2`).join(" ");
  return `0 ${cx.toFixed(6)} ${cy.toFixed(6)} ${w.toFixed(6)} ${h.toFixed(6)} ${kpts}`;
}

// --- review mode helpers ------------------------------------------------
// parse a label file into per-plate quads of normalized {x,y} corners
function quadsOf(text){
  return text.split("\n").filter(l => l.split(/\s+/).length >= 17).map(l => {
    const k = l.trim().split(/\s+/).slice(5).map(Number);
    return [0, 1, 2, 3].map(i => ({ x: k[i * 3], y: k[i * 3 + 1] }));
  });
}
// signed shoelace area; its SIGN is the corner winding. correct tl,tr,br,bl order
// winds one way, a diagonal swap (corners 2<->4) flips it -> the minority sign is
// the mislabelled set.
const winding = q => q.reduce((s, p, i) => {
  const n = q[(i + 1) % 4]; return s + p.x * n.y - n.x * p.y; }, 0);
// self-intersecting quad = an adjacent-corner swap (bowtie): non-adjacent edges cross
const ccw = (a, b, c) => (c.y - a.y) * (b.x - a.x) > (b.y - a.y) * (c.x - a.x);
const segInt = (a, b, c, d) => ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
const selfInt = q => segInt(q[0], q[1], q[2], q[3]) || segInt(q[1], q[2], q[3], q[0]);
// geometric role mismatch: stored order != tl,tr,br,bl by position. catches
// rotations too, but false-flags strongly tilted plates (hence a separate mode)
const geomMis = q => {
  const i = [0, 1, 2, 3].sort((a, b) => q[a].y - q[b].y);
  const top = i.slice(0, 2).sort((a, b) => q[a].x - q[b].x);
  const bot = i.slice(2).sort((a, b) => q[a].x - q[b].x);
  return !(top[0] === 0 && top[1] === 1 && bot[1] === 2 && bot[0] === 3);
};
const shuffleArr = a => { for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; };

// build the review work list from FILES (explicit), REVIEW=flagged (bad winding),
// SAMPLE (random N), or everything. each item carries its stored quads.
async function reviewItems(){
  const data = {};   // stem -> quads
  for(const f of (await readdir(OUT_LBL)).filter(f => f.endsWith(".txt"))){
    const st = basename(f, ".txt");
    data[st] = quadsOf(await readFile(join(OUT_LBL, f), "utf8"));
  }
  let stems;
  if(process.env.FILES){
    let list;
    try { list = (await readFile(process.env.FILES, "utf8")).split(/\s+/); }
    catch { list = process.env.FILES.split(","); }
    stems = list.map(s => basename(s.trim()).replace(/\.[^.]+$/, "")).filter(s => data[s]);
  } else {
    stems = Object.keys(data);
    if(REVIEW === "flagged"){
      // high confidence: wrong winding (diagonal swap) or self-intersection
      // (adjacent swap). the minority winding sign is the mislabelled one.
      let pos = 0, neg = 0;
      for(const st of stems) for(const q of data[st]) (winding(q) >= 0 ? pos++ : neg++);
      const bad = pos >= neg ? -1 : 1;
      stems = stems.filter(st => data[st].some(q =>
        (winding(q) >= 0 ? 1 : -1) === bad || selfInt(q)));
    } else if(REVIEW === "suspect"){
      // broader sweep incl. rotations; noisier (tilted plates false-flag)
      stems = stems.filter(st => data[st].some(q => geomMis(q)));
    }
    const n = +process.env.SAMPLE || 0;
    if(n) stems = shuffleArr(stems).slice(0, n);
  }
  const items = [];
  for(const st of stems){
    const ext = EXTS.find(e => existsSync(join(OUT_IMG, st + e)));
    if(ext) items.push({ path: join(OUT_IMG, st + ext), stem: st, quads: data[st],
      review: true, keep: true, meta: { source: "review" } });
  }
  return items;
}

// stems already saved -> cheap pre-download filter for exact-URL repeats
async function labelledStems(){
  const set = new Set();
  try { for(const f of await readdir(OUT_IMG)) set.add(basename(f, extname(f))); } catch {}
  return set;
}

// content hashes of every image ever shown (saved OR rejected). this is the real
// dedup: it survives runs and catches the same photo arriving from another source
async function loadSeenHashes(){
  const set = new Set();
  try { for(const l of (await readFile(SEEN, "utf8")).split("\n")) if(l) set.add(l); } catch {}
  try { for(const f of await readdir(OUT_IMG))
    if(IMG_EXT.has(extname(f).toLowerCase())) set.add(sha1(await readFile(join(OUT_IMG, f)))); } catch {}
  return set;
}

// how many images were saved per query (from the provenance sidecars) -> feeds
// the junk rule in sources.mjs (older sidecars lack a query and just don't count)
async function loadSaveCounts(){
  const counts = {};
  try { for(const f of await readdir(OUT_IMG)) if(f.endsWith(".json")){
    try { const m = JSON.parse(await readFile(join(OUT_IMG, f))); if(m.query) counts[m.query] = (counts[m.query] || 0) + 1; } catch {}
  } } catch {}
  return counts;
}

// local inbox photos first, filtered against what's already labelled
async function localItems(seen){
  let files = [];
  try { files = (await readdir(INBOX)).filter(f => IMG_EXT.has(extname(f).toLowerCase())); } catch {}
  return files.map(f => ({
    path: join(INBOX, f), keep: true, local: true, meta: { source: "inbox" },
    stem: basename(f, extname(f)).replace(/[^\w.-]+/g, "_"),
  })).filter(it => !seen.has(it.stem));
}

// fetch + download one online image; "retry" on a transient failure, null when
// the sources are exhausted
async function fetchItem(seen, seenHashes){
  const it = await nextImage(s => seen.has(s));
  if(!it) return null;
  seen.add(it.stem);   // mark before the hash check so a dup isn't re-downloaded
  const ext = /\.png(\?|$)/i.test(it.url) ? ".png" : ".jpg";
  const path = join(tmpdir(), it.stem + ext);
  try { await download(it.url, path); } catch { return "retry"; }
  const hash = sha1(await readFile(path));
  if(seenHashes.has(hash)){ await unlink(path).catch(() => {}); return "retry"; }   // same photo, any source/run
  return { path, stem: it.stem, hash, meta: it.meta, query: it.query, keep: false };
}

// show which queries earn good ratings, best first (weight = smoothed mean score);
// a leading "x" marks a query the junk rule has dropped from rotation
function printRatings(){
  const rows = ratings().filter(r => r.n > 0 || r.junk);
  if(!rows.length) return;
  console.log("query ranking (weight  ratings  saved):");
  rows.slice(0, 16).forEach(r => console.log(`  ${r.junk ? "x" : " "} ${r.w.toFixed(2)}  n=${r.n}  s=${r.saves}  ${r.q}`));
}

// wait until the auto-detect for the freshly loaded image has settled
async function waitDetect(p){
  await p.waitForFunction(() => window.__bb?.hasImage(), { timeout: 15000 }).catch(() => {});
  await new Promise(r => setTimeout(r, 250));   // let autoDetect start (button disables)
  await p.waitForFunction(
    () => { const b = document.querySelector("#autodetect"); return b && !b.disabled; },
    { timeout: 20000, polling: 200 }).catch(() => {});
}

async function main(){
  await mkdir(OUT_IMG, { recursive: true });
  await mkdir(OUT_LBL, { recursive: true });
  await mkdir(INBOX, { recursive: true });

  const seen = await labelledStems();
  const seenHashes = await loadSeenHashes();
  setSaveCounts(await loadSaveCounts());   // seed the junk rule
  const local = await localItems(seen);
  const names = sourceNames();
  console.log(`sources: ${["inbox", ...names].join(", ")}   (already labelled: ${seen.size})`);
  printRatings();
  if(!names.length && !local.length)
    console.log("no online sources reachable and inbox empty — set PEXELS_KEY / UNSPLASH_KEY or drop files in inbox/");

  const b = await puppeteer.launch({ headless: false, defaultViewport: null,
    args: ["--start-maximized"] });
  const p = (await b.pages())[0] || await b.newPage();
  // ?annotate loads the app's slim annotation mode (no tour, no effect ui); the
  // app owns the Save/Skip buttons + S/D/Q keys and calls window.__bbAction
  const appUrl = new URL(APP); appUrl.searchParams.set("annotate", "");
  await p.goto(appUrl.href, { waitUntil: "networkidle0" });

  let resolveAction = null;
  await p.exposeFunction("__bbAction", (action, pts) => { resolveAction?.({ action, pts }); });

  await pushRatings(p);   // show whatever ranking we start with
  const reviewQueue = REVIEW ? await reviewItems() : null;
  if(REVIEW) console.log(`\nreview mode (${REVIEW}): ${reviewQueue.length} labelled image(s) to check. S=save  D=skip  Q=quit`);
  let saved = 0, shown = 0;
  for(;;){
    let item;
    if(REVIEW){
      item = reviewQueue.shift();
      if(!item){ console.log("\nreview complete"); break; }
    } else {
      // next item: inbox first, then a rolling fetch from the online sources
      item = local.shift();
      if(!item){ console.log("  inbox empty, fetching from online sources…");
        let f; do { f = await fetchItem(seen, seenHashes); } while(f === "retry"); item = f; }
      if(!item){ console.log("\nno more images available"); break; }
      seen.add(item.stem);
      // record the content hash so this photo never comes back, even after a restart
      const h = item.hash || sha1(await readFile(item.path));
      if(!seenHashes.has(h)){ seenHashes.add(h); await appendFile(SEEN, h + "\n").catch(() => {}); }
    }

    const m = item.meta;
    const tLoad = Date.now();
    await status(p, REVIEW ? `pruefe ${item.stem} …` : `lade Bild von ${m.source} …`);
    console.log(`  [${item.stem}] uploading…`);
    await (await p.$("#file")).uploadFile(item.path);
    console.log(`  uploaded (+${Date.now()-tLoad}ms), waiting for detect…`);
    await waitDetect(p);
    console.log(`  detect settled (+${Date.now()-tLoad}ms), awaiting your S/D…`);
    // review: replace the model suggestion with the stored corners to correct
    if(item.review) await p.evaluate(qs => window.__bbLoad(qs), item.quads);
    shown++;
    console.log(REVIEW
      ? `\n[${shown}/${reviewQueue.length + shown}] review ${item.stem}  (${item.quads.length} plate(s))`
      : `\n[${shown}] ${m.source}${m.author ? ` · ${m.author}` : ""}${m.license ? ` · ${m.license}` : ""}`);
    if(!REVIEW && m.page) console.log(`     ${m.page}`);
    console.log(REVIEW ? "     Ecken pruefen (2&4 oft vertauscht), Extra-Plates entfernen. S=save  D=skip  Q=quit"
                       : "     plate only, no holder, clean domain shots. S=save  D=reject  Q=quit");

    // image + suggestion are ready: clear the action bar's busy state so keys/buttons
    // act again (they were greyed on the previous save/skip to signal the load gap)
    await p.evaluate(() => window.__bbReady && window.__bbReady()).catch(() => {});
    const { action, pts } = await new Promise(res => { resolveAction = res; });
    resolveAction = null;

    if(action === "quit"){ if(!item.keep) await unlink(item.path).catch(() => {}); break; }

    // review: S overwrites the label in place, D leaves it untouched
    if(item.review){
      if(action === "skip"){ await status(p, "unveraendert"); console.log("  unchanged"); continue; }
      await writeFile(join(OUT_LBL, item.stem + ".txt"), pts.map(poseLabel).join("\n") + "\n");
      saved++;
      await status(p, `korrigiert (${saved})`);
      console.log(`  updated ${pts.length} plate(s)  (${saved} fixed)`);
      continue;
    }

    // optional slider rating for this image (null unless you moved it)
    const rating = await p.evaluate(() => window.__bb.rating && window.__bb.rating()).catch(() => null);
    if(action === "skip"){ if(!item.keep || item.local) await unlink(item.path).catch(() => {});
      if(rating != null){ recordRating(item.query, rating); await pushRatings(p); }
      await status(p, "abgelehnt"); console.log("  rejected"); continue; }

    // pts is an array of quads (one or more plates) -> one YOLO-pose line each
    const ext = extname(item.path) || ".jpg";
    await copyFile(item.path, join(OUT_IMG, item.stem + ext));
    await writeFile(join(OUT_LBL, item.stem + ".txt"), pts.map(poseLabel).join("\n") + "\n");
    await writeFile(join(OUT_IMG, item.stem + ".json"), JSON.stringify({ ...m, query: item.query }) + "\n");   // provenance sidecar
    // drop the source after processing: online temp, or a now-labelled inbox
    // original (already copied into dataset above) -> inbox empties as you work it
    if(!item.keep || item.local) await unlink(item.path).catch(() => {});
    if(rating != null) recordRating(item.query, rating);
    await pushRatings(p);
    saved++;
    await status(p, `gespeichert (${saved})`);
    console.log(`  saved ${pts.length} plate(s) -> dataset/  (${saved} total)`);
  }

  await b.close();
  console.log(`\ndone, ${saved} labelled samples in dataset/`);
  printRatings();
}
main().catch(e => { console.error(e); process.exit(1); });
